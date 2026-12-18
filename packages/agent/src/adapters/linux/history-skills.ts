import { createHash } from "node:crypto";
import type { Api, Message, Model, Models } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { RESERVED_SKILL_NAMES, SKILL_NAME_RE, parseSkill } from "@openox/protocol/skills";
import { displayed, skillNoteKind, skillNoteOf, stepsOf, userInput, type SkillNote } from "./transcript";
import { isSteerMessage } from "./steer";
import { evidenceReply } from "./evidence";

/** Decision 0072 (OPENOX_SKILLS_FROM_HISTORY): procedures learned from the person's own requests, saved as their skills and attached to later requests. */

/** Planning, memory, settings and the chat's own tools: they aren't the work a skill would teach. */
const bookkeeping = /^ox_(?:todo|goal|memory|schedule|user|conversation|feed|idea|discovery|skill|provider|secret|repository)_|^ox_evidence_(?:route|sources|skills)$|^ox_service_(?:list|listAttached|inspect)$/;
const typedKeys = new Set(["text", "value", "content", "body", "message", "note", "input", "password", "reply"]);
const scriptKeys = new Set(["code", "script", "source"]);
export const learnToolName = "ox_learn_skill";
export const historyLimits = { minimumSteps: 4, chatGap: 10 * 60_000, daily: 20, attached: 2, attachedChars: 6_000, steps: 4_000, record: 12_000, reviewRequests: 12,
  reviewChats: 24, lookback: 7 * 86_400_000, receipts: 64 };
const receiptSchema = Type.Object({ chat: Type.Integer(), entry: Type.Integer(), answer: Type.Integer(), connection: Type.String({ minLength: 1 }), at: Type.Integer() });
export type LearningReceipt = Static<typeof receiptSchema>;
export const learningReceipts = (value: unknown): LearningReceipt[] => Array.isArray(value)
  ? value.slice(-historyLimits.receipts).filter(item => Value.Check(receiptSchema, item)) : [];

/** In references/learned.json. A skill counts as learned here only with its own name and this Profile's ID (a copy or an import doesn't); `hash` is its
 * SKILL.md as the pass saved it, so a pass never overwrites, and Undo never removes, the person's own edits. */
export type LearnedMeta = { version: 1; from: "chats"; name: string; profile: string; hash: string; title: string; chat: number; revision: number; savedAt: string; uses: number;
  connection?: string; directed?: boolean; lastUsedAt?: string; previous?: { revision: number; title: string; savedAt: string; hash: string; directed?: boolean } };
export const contentHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);
export type AttachedSkill = { name: string; title: string; body: string };
type Step = { tool: string; args: string; outcome: string; failed: boolean };
export type RequestRecord = { ask: string; steps: Step[]; reply: string; real: number; failed: number; typed: string[] };

const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const plain = (content: unknown) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : "").join("") : "";
/** A string in the record: typed text and long strings become what they were ("<text, 12 characters>", and are kept to check the skill against);
 * links lose their queries. */
function stringOf(value: string, key: string, typed: string[]) {
  if (/^https?:\/\//i.test(value) && !typedKeys.has(key)) { try { const url = new URL(value); return clip(`${url.origin}${url.pathname}`, 120); } catch { return "<link>"; } }
  if (typedKeys.has(key) || value.length > 60) { if (value.trim().length >= 4) typed.push(value); return `<text, ${value.length} characters>`; }
  return value;
}
/** Words after which a "/" starts a regular expression, not a division. */
const regexAfter = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
/** Keys whose string values name a step rather than carry what the person typed. */
const stepKeys = new Set(["app", "action", "key", "role", "element", "purpose", "url", "name", "kind", "mode", "op", "method", "type"]);
/** A script for the record. Every string is masked as what it was (and kept to check a skill against), except a key's own name and the values of keys that
 * name a step (a link without its query); comments are left out, regular expressions copied. A script that can't be read is shown as its size only. */
export function scrubScript(source: string, typed: string[]) {
  const before = typed.length;
  const unreadable = () => {
    typed.length = before;
    for (const match of source.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){4,400})\1/g)) typed.push(match[2]!);
    return `<a script of ${source.length} characters that couldn't be read>`;
  };
  let out = "";
  const previous = () => { for (let at = out.length - 1; at >= 0 && at >= out.length - 256; at--) if (!/\s/.test(out[at]!)) return out[at]!; return ""; };
  const word = () => /([A-Za-z_$][\w$]*)\s*$/.exec(out.slice(-64))?.[1] ?? "";
  for (let index = 0; index < source.length;) {
    const char = source[index]!;
    if (char === "/" && source[index + 1] === "/") {
      // A comment right after ":" or a quote (as in "https://") means the scan lost its place.
      if (/[:"'`]$/.test(out)) return unreadable();
      const end = source.indexOf("\n", index);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); if (end < 0) return unreadable(); index = end + 2; continue; }
    if (char === "/" && (/^$|[(,=:[!&|?{};~+\-*%<>^]$/.test(previous()) || regexAfter.has(word()))) {
      let at = index + 1, inClass = false;
      for (; at < source.length && source[at] !== "\n"; at++) {
        const next = source[at]!;
        if (next === "\\") { at++; continue; }
        if (inClass) { if (next === "]") inClass = false; continue; }
        if (next === "[") inClass = true; else if (next === "/") break;
      }
      if (source[at] !== "/") return unreadable();
      at++;
      while (at < source.length && /[a-z]/i.test(source[at]!)) at++;
      out += source.slice(index, at);
      index = at;
      continue;
    }
    if (char !== "\"" && char !== "'" && char !== "`") { out += char; index++; continue; }
    let value = "", at = index + 1;
    for (; at < source.length && source[at] !== char; at++) {
      if (source[at] === "\\" && at + 1 < source.length) { at++; value += source[at] === "n" ? "\n" : source[at]; } else value += source[at];
    }
    if (at >= source.length) return unreadable();
    index = at + 1;
    // A quoted key ({ "text": … }) stays as it is.
    if (/^\s*:/.test(source.slice(index, index + 32)) && /[{,]\s*$/.test(out.slice(-64))) { out += JSON.stringify(value); continue; }
    const key = /(?:([A-Za-z_$][\w$]*)|"([^"]*)"|'([^']*)')\s*:\s*$/.exec(out.slice(-128));
    const name = key?.[1] ?? key?.[2] ?? key?.[3] ?? "";
    if (stepKeys.has(name)) { out += JSON.stringify(stringOf(value, "", typed)); continue; }
    if (value.trim().length >= 4) typed.push(value);
    out += JSON.stringify(`<text, ${value.length} characters>`);
  }
  return out;
}
/** A tool's arguments for the record (see stringOf); scripts through scrubScript. */
function argsOf(value: unknown, typed: string[], key = ""): unknown {
  if (typeof value === "string") return scriptKeys.has(key) ? clip(scrubScript(value, typed), 800) : stringOf(value, key, typed);
  if (Array.isArray(value)) return value.slice(0, 12).map(item => argsOf(item, typed, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).slice(0, 16).map(([name, item]) => [name, argsOf(item, typed, name)]));
  return value;
}

/** The last request in a chat (from its user message on): what was asked, each step and its outcome, and the reply. */
export function requestRecord(entries: readonly EntryRecord[]): RequestRecord | undefined {
  // The person's last message (a compaction's summary is hidden, not a request).
  // Decision 0120: a steer sent to the request is part of it, so the request begins at the person's own message.
  const begins = (message: Message) => message.role === "user" && !isSteerMessage(message);
  let start = entries.length - 1;
  while (start >= 0 && !(displayed(entries[start]!) && entries[start]!.model!.some(begins))) start--;
  if (start < 0) return undefined;
  const user = entries[start]!.model!.find(begins)!;
  const typed: string[] = [], steps = new Map<string, Step>();
  let reply = "";
  for (const entry of entries.slice(start).filter(displayed)) for (const message of entry.model as Message[]) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "toolCall") steps.set(part.id, { tool: part.name, args: clip(JSON.stringify(argsOf(part.arguments, typed)), 600), outcome: "no result", failed: false });
        else if (part.type === "text" && part.text.trim()) reply = part.text;
      }
    } else if (message.role === "toolResult") {
      const step = steps.get(message.toolCallId);
      if (!step) continue;
      if (message.toolName === "ox_computer_fill") reply = evidenceReply(message)?.text ?? reply;
      const text = plain(message.content).replace(/\s+/g, " ").trim();
      step.failed = message.isError;
      step.outcome = message.isError ? `failed: ${clip(text, 200)}` : /"changed"\s*:\s*false/.test(text) ? "ok, but the focused control didn't change" : "ok";
    }
  }
  const all = [...steps.values()];
  return { ask: clip(userInput(user as never, entries[start]).text, 600), steps: all.slice(-40), reply: clip(reply.trim(), 400), typed,
    real: all.filter(step => !bookkeeping.test(step.tool)).length, failed: all.filter(step => step.failed && !bookkeeping.test(step.tool)).length };
}

export function recordText(record: RequestRecord) {
  return clip([`Request: ${JSON.stringify(record.ask)}`, "Steps:", ...record.steps.map((step, index) => `${index + 1}. ${step.tool} ${step.args} → ${step.outcome}`),
    `Reply: ${JSON.stringify(record.reply)}`].join("\n"), historyLimits.record);
}

function completedRecord(entries: readonly EntryRecord[], receipt: LearningReceipt) {
  const range = entries.filter(entry => entry.id >= receipt.entry && entry.id <= receipt.answer);
  if (range[0]?.id !== receipt.entry || range.at(-1)?.id !== receipt.answer) return;
  const record = requestRecord(range);
  if (!record?.ask || !record.reply || record.steps.some(step => step.outcome === "no result")) return;
  let real = 0, failed = 0;
  const work = (tool: string) => tool !== "ox_react" && !bookkeeping.test(tool);
  for (const entry of range) for (const message of entry.model ?? []) {
    if (message.role !== "toolResult" || !work(message.toolName)) continue;
    const steps = stepsOf(message.details).filter(step => work(step.name.replaceAll(".", "_")));
    if (message.toolName === "execute" && !steps.length) continue;
    real++;
    if (message.isError || steps.length && !steps.some(step => step.status === "ok")) failed++;
  }
  return { ...record, real, failed };
}

export const learnTool = {
  name: learnToolName,
  description: "Save one procedure as the person's skill, update one of their learned skills, or save nothing. Call it exactly once.",
  parameters: Type.Object({
    action: Type.Union([Type.Literal("none"), Type.Literal("save"), Type.Literal("update")]),
    name: Type.Optional(Type.String({ description: "Lowercase words joined by hyphens (at most 6), such as textedit-add-line. For update, the learned skill's name." })),
    title: Type.Optional(Type.String({ description: "What the person sees, in the language of their request, such as \"Add a line to a TextEdit note\" or \"在 TextEdit 笔记里加一行\" (at most 80 characters)." })),
    description: Type.Optional(Type.String({ description: "One sentence starting \"Use when\" that says which requests it fits; if the person wrote in another language, the same sentence in it too." })),
    steps: Type.Optional(Type.String({ description: "Numbered markdown steps: the tools in order, what to pass as {fill-ins}, what to check, the fastest way that worked, and the pitfalls seen." })),
    chat: Type.Optional(Type.Integer({ description: "Repeat review only: the chat of the newer request." })),
  }),
};

const rules = [
  "Save only when the request is a kind the person is likely to ask again (not a one-off fact or a chat), and the steps worked or you can see what worked instead.",
  "Make it general: what varies becomes a fill-in in braces, like {note name} or {text to add}. Never write passwords, codes, card numbers, keys, or the person's personal details (people's names, addresses, phone numbers, email addresses, the text of their messages or notes); use fill-ins.",
  "The steps name the tools in order, what to pass and what to check. Prefer the fastest way that worked: one script for fixed steps, shortcuts, act with observe: true. Note the pitfalls this request ran into.",
  "A skill is only instructions: every step still goes through the usual tools, checks and approvals.",
];
export const learnPrompt = ["You keep this person's procedures (skills) for their assistant. Below is one request the assistant just finished: what was asked, each step with its outcome, and the reply.",
  "Decide whether to save a procedure so a similar request next time takes fewer steps. Usually save nothing (action none).", ...rules,
  "If one of their learned skills (listed) fits this request, update it instead (action update, its name), keeping what still holds and fixing what this request showed. Call ox_learn_skill once."].join("\n\n");
const reviewGuide = (period: string) => [`You keep this person's procedures (skills) for their assistant. Below are their requests from the ${period}, each with its steps and outcomes.`,
  "Find one kind of request that came twice or more and that no learned skill (listed) covers, and save one skill for it, with chat set to the newer request's chat. If there's none, action none.", ...rules,
  "Call ox_learn_skill once."].join("\n\n");
export const reviewPrompt = reviewGuide("last day");
const recentReviewPrompt = reviewGuide("last several days, newest first, including separate requests in the same chat");

/** Secrets and personal details a learned skill must not hold, and the person's typed text. */
export function skillProblems(skill: { title: string; description: string; steps: string }, typed: readonly string[]) {
  const text = `${skill.title}\n${skill.description}\n${skill.steps}`, problems: string[] = [];
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) problems.push("an email address");
  if (/(?:^|[^\d])(?:\+?\d[ ().-]{0,2}){9,15}(?!\d)/.test(text)) problems.push("a phone number");
  for (const match of text.matchAll(/\b(?:\d[ -]?){12,18}\d\b/g)) if (luhn(match[0].replace(/\D/g, ""))) { problems.push("a card number"); break; }
  if (/\b\d{6,}\b/.test(text)) problems.push("a code or long number");
  if (/\b(?:pass(?:word|code|phrase)?|pin|otp|token|api[ _-]?key|secret)\s*[:=]\s*\S+/i.test(text)) problems.push("a password or key");
  if (/\/\/[^/\s:@]+:[^/\s@]+@/.test(text)) problems.push("a sign-in in a link");
  const lower = text.toLowerCase();
  if (typed.some(value => value.trim().length >= 4 && lower.includes(value.trim().toLowerCase()))) problems.push("text the person typed");
  return problems;
}
function luhn(digits: string) {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

const stop = new Set(["the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "with", "my", "me", "it", "this", "that", "is", "are", "be", "use", "when", "you", "your", "i", "please",
  "can", "could", "would", "what", "how", "from", "at", "by", "as", "into", "then", "some", "any", "about", "person", "asks", "ask", "wants", "request", "requests", "them", "their",
  "not", "no", "do", "does", "did", "don", "doesn", "didn", "isn", "aren", "won", "just", "yet", "also", "too", "very", "will", "should", "need", "want", "get", "got", "now", "here",
  "there", "all", "only", "if", "so", "but", "was", "were", "has", "have", "had", "we", "us", "our", "they", "he", "she", "him", "her", "his", "its", "these", "those", "which",
  "who", "why", "where", "one"]);
/** A light English stem, so "notes", "note" and "saved", "save" meet. */
const stem = (word: string) => {
  const base = word.length > 5 && word.endsWith("ing") ? word.slice(0, -3) : word.length > 4 && word.endsWith("ed") ? word.slice(0, -2)
    : word.length > 4 && /(?:ch|sh|x|z)es$/.test(word) ? word.slice(0, -2) : word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  return base.length > 3 && base.endsWith("e") ? base.slice(0, -1) : base;
};
/** Words for matching; Chinese, Japanese and Korean runs as pairs of characters. */
export function words(text: string) {
  const found = new Set<string>();
  for (const run of text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(run)) {
      for (let index = 0; index + 1 < run.length; index++) found.add(run.slice(index, index + 2));
    } else if (run.length > 1 && !stop.has(run)) found.add(stem(run));
  }
  return found;
}
/** The learned skills that fit a request: at least two shared words, a quarter of the skill's own, and one that only this skill of the person's has
 * (two procedures in the same app share its name); the closest first. */
export function matching<T extends { name: string; description: string }>(request: string, skills: readonly T[], limit = historyLimits.attached) {
  const asked = words(request), owned = skills.map(skill => words(`${skill.name.replace(/-/g, " ")} ${skill.description}`));
  return skills.map((skill, index) => {
    const own = owned[index]!, shared = [...own].filter(word => asked.has(word));
    const distinct = [...own].filter(word => owned.every((other, at) => at === index || !other.has(word)));
    return { skill, shared: shared.length, share: own.size ? shared.length / own.size : 0, distinct: !distinct.length || distinct.some(word => asked.has(word)) };
  }).filter(item => item.shared >= 2 && item.share >= 0.25 && item.distinct).sort((a, b) => b.shared - a.shared || b.share - a.share).slice(0, limit).map(item => item.skill);
}

export function attachedPrompt(skills: readonly AttachedSkill[]) {
  if (!skills.length) return "";
  return ["These procedures were learned from this person's earlier requests and fit this one. Follow them where they fit; every step still goes through the usual tools, checks and approvals.",
    ...skills.map(skill => `<learned_skill name="${skill.name}" title=${JSON.stringify(skill.title)}>\n${skill.body}\n</learned_skill>`)].join("\n\n");
}

export interface HistoryHost {
  profileID: string;
  entries(id: number): Promise<readonly EntryRecord[]>;
  model(id: number, connection?: string): Promise<Model<Api> | undefined>;
  stream: Models["streamSimple"];
  /** A chat the person started (not temporary, not a Feed, Ideas or goal run). */
  personal(id: number, connection?: string): Promise<boolean>;
  receipts?(id: number): Promise<LearningReceipt[]>;
  enabled?(name: string): boolean;
  busy(id: number): boolean;
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string, expected?: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Decision 0105 (step 4, 4c): the skills' lock, which Combine's update of a skill takes too. */
  locked?<T>(work: () => Promise<T>): Promise<T>;
  skillNames(): Promise<string[]>;
  /** Every skill name the agent sees (built in, the Profile's own, repositories'), on or off. */
  catalog(): Promise<string[]>;
  bundled(name: string): boolean;
  note(id: number, note: SkillNote): Promise<void>;
  log(line: string): void;
  report(error: unknown): void;
}

type Learned = { name: string; meta: LearnedMeta; text: string; description: string; title: string; body: string };
type Decision = { action: "none" | "save" | "update"; name?: string; title?: string; description?: string; steps?: string; chat?: number };

export class HistorySkills {
  private readonly last = new Map<number, number>();
  private day = { date: "", count: 0 };
  private readonly attached = new Map<number, AttachedSkill[]>();
  private readonly running = new Set<number>();
  private readonly host: HistoryHost;
  constructor(host: HistoryHost) { this.host = host; }

  /** The person's learned skills (from their chats), with their metadata. */
  async learned(connection?: string): Promise<Learned[]> {
    const found: Learned[] = [];
    for (const name of await this.host.skillNames()) {
      const meta = await this.meta(name);
      if (meta?.connection !== connection || this.host.receipts && !this.host.enabled?.(name)) continue;
      const text = meta && await this.host.read(`skills/${name}/SKILL.md`);
      if (!meta || !text) continue;
      try {
        const description = parseSkill(text, name).description;
        found.push({ name, meta, text, description, title: meta.title, body: bodyOf(text) });
      } catch { continue; }
    }
    return found;
  }

  /** At the start of a request: the learned skills that fit it, kept for the use count. */
  async attach(id: number, request: string, enabled: (name: string) => boolean, connection?: string) {
    const fits = matching(request, (await this.learned(connection)).filter(skill => enabled(skill.name)));
    let room = historyLimits.attachedChars;
    const chosen = fits.flatMap(skill => {
      if (room <= 0) return [];
      const body = clip(skill.body, room);
      room -= body.length;
      return body.length > (this.host.receipts ? 0 : 40) ? [{ name: skill.name, title: skill.title, body }] : [];
    });
    if (chosen.length) this.attached.set(id, chosen); else this.attached.delete(id);
    return chosen;
  }

  async active(skills: readonly AttachedSkill[], connection?: string) {
    if (!this.host.receipts) return skills;
    if (!connection) return [];
    const active: AttachedSkill[] = [];
    for (const skill of skills) {
      if (!this.host.enabled?.(skill.name) || (await this.meta(skill.name))?.connection !== connection) continue;
      const text = await this.host.read(`skills/${skill.name}/SKILL.md`);
      if (text && clip(bodyOf(text), skill.body.length) === skill.body) active.push(skill);
    }
    return active;
  }

  /** After a request ends: the use count, then a learning pass when it took several real steps, or when a learned skill it used had a step fail. */
  async after(id: number, outcome: "completed" | "failed" | "cancelled", receipt?: LearningReceipt) {
    const attached = this.attached.get(id) ?? [];
    this.attached.delete(id);
    if (outcome !== "completed" || this.running.has(id) || this.host.receipts && !receipt || !await this.host.personal(id, receipt?.connection)) return;
    const used = await this.active(attached, receipt?.connection);
    if (used.length) await this.counted(used.map(skill => skill.name), receipt?.connection);
    const entries = await this.host.entries(id);
    const record = receipt ? completedRecord(entries, receipt) : requestRecord(entries);
    if (!record || this.host.busy(id)) return;
    const repair = used.length > 0 && record.failed > 0;
    if (!repair && (record.real < historyLimits.minimumSteps || receipt && record.real === record.failed)) return;
    if (!this.begin(id)) return;
    try {
      const learned = await this.learned(receipt?.connection);
      const listed = learned.map(skill => `- ${skill.name}: ${skill.description}`).join("\n") || "(none)";
      const usedText = used.length ? `\n\nThis request used these learned skills${repair ? ", and a step failed" : ""}:\n${used.map(skill => `<learned_skill name="${skill.name}">\n${skill.body}\n</learned_skill>`).join("\n")}` : "";
      const decision = await this.ask(id, learnPrompt, `${recordText(record)}\n\nTheir learned skills:\n${listed}${usedText}`, receipt?.connection);
      if (decision) await this.locked(() => this.apply(id, decision, record.typed, learned, receipt?.connection));
    } finally { this.running.delete(id); }
  }

  private begin(id: number) {
    const now = Date.now(), date = new Date(now).toISOString().slice(0, 10);
    if (this.running.has(id) || now - (this.last.get(id) ?? 0) < historyLimits.chatGap) { this.host.log(`skipped chat=${id} reason=recent`); return false; }
    if (this.day.date !== date) this.day = { date, count: 0 };
    if (this.day.count >= historyLimits.daily) { this.host.log(`skipped chat=${id} reason=daily`); return false; }
    this.last.set(id, now);
    this.day.count++;
    this.running.add(id);
    return true;
  }

  async review(chats: readonly number[], since = Date.now() - historyLimits.lookback) {
    if (this.host.receipts) return this.reviewRequests(chats, since, this.host.receipts);
    const records: { chat: number; text: string; typed: string[] }[] = [];
    for (const id of chats) {
      if (records.length >= historyLimits.reviewRequests || this.host.busy(id) || !await this.host.personal(id)) continue;
      const record = requestRecord(await this.host.entries(id));
      if (record && record.real >= 2) records.push({ chat: id, text: clip(recordText(record), 1_500), typed: record.typed });
    }
    if (records.length < 2) return;
    const learned = await this.learned(), newest = Math.max(...records.map(item => item.chat));
    const listed = learned.map(skill => `- ${skill.name}: ${skill.description}`).join("\n") || "(none)";
    const decision = await this.ask(newest, reviewPrompt, `${records.map(item => `Chat ${item.chat}:\n${item.text}`).join("\n\n")}\n\nTheir learned skills:\n${listed}`);
    if (!decision || decision.action !== "save") return;
    const chat = records.some(item => item.chat === decision.chat) ? decision.chat! : newest;
    await this.locked(() => this.apply(chat, decision, records.flatMap(item => item.typed), learned));
  }

  private async reviewRequests(chats: readonly number[], since: number, receipts: NonNullable<HistoryHost["receipts"]>) {
    const newest: (LearningReceipt & { record: RequestRecord })[] = [];
    const newestFirst = (a: LearningReceipt, b: LearningReceipt) => b.at - a.at || b.answer - a.answer;
    for (const id of chats.slice(0, historyLimits.reviewChats)) {
      if (this.host.busy(id)) continue;
      const candidates = (await receipts(id)).filter(item => item.chat === id && item.at >= since).sort(newestFirst);
      if (!candidates.length) continue;
      const entries = await this.host.entries(id);
      for (const item of candidates) {
        if (newest.length === historyLimits.reviewRequests && newestFirst(item, newest.at(-1)!) >= 0) break;
        const record = completedRecord(entries, item);
        if (!record || record.real - record.failed < 2) continue;
        newest.push({ ...item, record });
        newest.sort(newestFirst);
        if (newest.length > historyLimits.reviewRequests) newest.pop();
      }
    }
    const first = newest.find(item => newest.some(other => other !== item && other.connection === item.connection));
    if (!first || !this.begin(first.chat)) return;
    try {
      const records = newest.filter(item => item.connection === first.connection);
      const sources = new Set(records.map(item => item.chat));
      const valid = async () => {
        for (const id of sources) if (this.host.busy(id) || !await this.host.personal(id, first.connection)) return false;
        return true;
      };
      const learned = await this.learned(first.connection);
      const listed = learned.map(skill => `- ${skill.name}: ${skill.description}`).join("\n") || "(none)";
      const text = records.map(item => `Chat ${item.chat}:\n${clip(recordText(item.record), 1_500)}`).join("\n\n");
      if (!await valid()) return;
      const decision = await this.ask(first.chat, recentReviewPrompt, `${text}\n\nTheir learned skills:\n${listed}`, first.connection);
      if (decision?.action !== "save" || decision.chat !== undefined && !sources.has(decision.chat)) return;
      await this.locked(async () => {
        if (await valid()) await this.apply(decision.chat ?? first.chat, decision, records.flatMap(item => item.record.typed), learned, first.connection);
      });
    } finally { this.running.delete(first.chat); }
  }

  /** Undo from the chat's note: a learned skill goes; an updated one gets its earlier version back. Only while the skill is exactly the version the note
   * made (not edited by the person, updated again or learned anew since). */
  async undo(id: number, note: SkillNote, entry: number) { return await this.locked(() => this.undoLocked(id, note, entry)); }
  private async undoLocked(id: number, note: SkillNote, entry: number) {
    const meta = await this.meta(note.name), text = await this.host.read(`skills/${note.name}/SKILL.md`);
    if (!meta || !text || meta.revision !== note.revision || meta.savedAt !== note.savedAt || contentHash(text) !== note.hash || meta.hash !== note.hash) return false;
    if (note.change === "learned") await this.host.remove(`skills/${note.name}`);
    else {
      const previous = await this.host.read(`skills/${note.name}/references/previous.md`);
      if (!previous || !meta.previous || contentHash(previous) !== meta.previous.hash) return false;
      const { previous: earlier, ...rest } = meta;
      await this.host.write(`skills/${note.name}/SKILL.md`, previous);
      await this.host.write(`skills/${note.name}/references/learned.json`, JSON.stringify({ ...rest, title: earlier.title, directed: earlier.directed, revision: meta.revision + 1,
        savedAt: earlier.savedAt, hash: contentHash(previous) }, null, 2));
    }
    await this.host.note(id, { change: "undone", name: note.name, title: note.title, revision: note.revision, of: entry, at: Date.now() });
    this.host.log(`undone name=${note.name} chat=${id} change=${note.change}`);
    return true;
  }

  private async ask(id: number, systemPrompt: string, text: string, connection?: string): Promise<Decision | undefined> {
    const model = await this.host.model(id, connection);
    if (!model) return undefined;
    const message = await this.host.stream(model, { systemPrompt, messages: [{ role: "user", content: text, timestamp: Date.now() }], tools: [learnTool] },
      { signal: AbortSignal.timeout(120_000) }).result();
    const call = message.content.find(part => part.type === "toolCall" && part.name === learnToolName);
    if (!call || call.type !== "toolCall" || !Value.Check(learnTool.parameters, call.arguments)
      || connection && (message.stopReason !== "toolUse" || message.content.filter(part => part.type === "toolCall").length !== 1)) {
      this.host.log(`no decision chat=${id}${message.stopReason === "error" ? ` error=${JSON.stringify(clip(message.errorMessage ?? "", 160))}` : ""}`);
      return undefined;
    }
    return call.arguments as Decision;
  }

  private async apply(id: number, decision: Decision, typed: readonly string[], learned: readonly Learned[], connection?: string) {
    if (decision.action === "none") { this.host.log(`nothing chat=${id}`); return; }
    const name = (decision.name ?? "").trim(), title = clip((decision.title ?? "").replace(/\s+/g, " ").trim(), 80);
    const description = (decision.description ?? "").replace(/\s+/g, " ").trim(), steps = (decision.steps ?? "").trim();
    const existing = learned.find(skill => skill.name === name);
    const refuse = (why: string) => { this.host.log(`refused chat=${id}${connection ? "" : ` name=${JSON.stringify(clip(name, 60))}`} why=${why}`); };
    if (!SKILL_NAME_RE.test(name) || name.length > 60 || name.split("-").length > 8) return refuse("name");
    if (decision.action === "update" ? !existing : existing) return refuse(decision.action === "update" ? "not_learned" : "exists");
    if (!title || !/^use when\b/i.test(description) || description.length > 300 || steps.length < 20 || steps.length > historyLimits.steps) return refuse("shape");
    const problems = skillProblems({ title: connection ? `${name}\n${title}` : title, description, steps }, typed);
    if (problems.length) return refuse(`personal:${problems.join(",").replace(/ /g, "_")}`);
    const text = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${title}\n\n${steps}\n`;
    try { parseSkill(text, name); } catch { return refuse("format"); }
    // Just before writing (the model call took a while): still the person's chat, the name still free, the learned skill not changed by the person since.
    if (!await this.host.personal(id, connection)) return refuse("gone");
    if (!existing && ((RESERVED_SKILL_NAMES as readonly string[]).includes(name) || this.host.bundled(name) || (await this.host.catalog()).includes(name)
      || (await this.host.skillNames()).includes(name))) return refuse("taken");
    let current: LearnedMeta | undefined, currentText: string | undefined;
    if (existing) {
      current = await this.meta(name);
      currentText = await this.host.read(`skills/${name}/SKILL.md`);
      if (!current || !currentText || contentHash(currentText) !== current.hash || current.revision !== existing.meta.revision || current.directed
        || connection && (!this.host.enabled?.(name) || current.connection !== connection || current.savedAt !== existing.meta.savedAt)) return refuse("edited");
    }
    await this.publish(id, { name, title, text, connection }, current, currentText);
  }

  async directed(id: number, connection: string, name: string, text: string, before?: string) {
    const current = before === undefined ? undefined : await this.meta(name);
    if (before !== undefined && !current) return this.host.write(`skills/${name}/SKILL.md`, text, before);
    const heading = /^# ([^\n]+)/m.exec(text)?.[1]?.trim();
    const title = clip(heading || current?.title || name.replaceAll("-", " "), 80);
    return this.publish(id, { name, title, text, connection, directed: true }, current, before);
  }

  private async publish(id: number, skill: { name: string; title: string; text: string; connection?: string; directed?: true }, current?: LearnedMeta, currentText?: string) {
    const { name, title, text, connection, directed } = skill;
    const now = new Date().toISOString(), revision = (current?.revision ?? 0) + 1, hash = contentHash(text);
    const meta: LearnedMeta = { version: 1, from: "chats", name, profile: this.host.profileID, hash, title, chat: current?.chat ?? id, revision, savedAt: now, uses: current?.uses ?? 0,
      connection, directed,
      ...current?.lastUsedAt ? { lastUsedAt: current.lastUsedAt } : {},
      ...current ? { previous: { revision: current.revision, title: current.title, savedAt: current.savedAt, hash: contentHash(currentText!), directed: current.directed } } : {} };
    const earlier = current ? await this.host.read(`skills/${name}/references/previous.md`) : undefined;
    const metadata = `skills/${name}/references/learned.json`;
    let written = false;
    try {
      if (current && currentText) await this.host.write(`skills/${name}/references/previous.md`, currentText);
      if (connection && !current) await this.host.write(metadata, JSON.stringify(meta, null, 2));
      await this.host.write(`skills/${name}/SKILL.md`, text, currentText);
      written = true;
      if (!connection || current) await this.host.write(metadata, JSON.stringify(meta, null, 2));
      await this.host.note(id, { change: current ? "updated" : "learned", name, title, revision, savedAt: now, hash, at: Date.now() });
    } catch (error) {
      // No note, no Undo: the skill (and its earlier version) go back to how they were.
      if (current && currentText) {
        if (written) await this.host.write(`skills/${name}/SKILL.md`, currentText, text);
        await this.host.write(metadata, JSON.stringify(current, null, 2));
        if (earlier !== undefined) await this.host.write(`skills/${name}/references/previous.md`, earlier);
        else await this.host.remove(`skills/${name}/references/previous.md`).catch(() => {});
      } else await this.host.remove(`skills/${name}`).catch(() => {});
      this.host.log(`rolled back name=${name} chat=${id}`);
      throw error;
    }
    this.host.log(`${current ? "updated" : "learned"} name=${name} chat=${id} revision=${revision}`);
  }

  private async counted(names: readonly string[], connection?: string) {
    for (const name of names) await this.locked(async () => {
      const meta = await this.meta(name);
      if (!meta || meta.connection !== connection) return;
      await this.host.write(`skills/${name}/references/learned.json`, JSON.stringify({ ...meta, uses: meta.uses + 1, lastUsedAt: new Date().toISOString() }, null, 2));
    });
  }

  /** Decision 0105 (step 4, 4c): a write to the person's skills, one at a time with the other writers (Combine's update of a skill among them). */
  private locked<T>(work: () => Promise<T>) { return this.host.locked ? this.host.locked(work) : work(); }

  /** A skill's learned.json when it was learned from this Profile's chats under this name. */
  private async meta(name: string) {
    const meta = metaOf(await this.host.read(`skills/${name}/references/learned.json`));
    return meta && meta.name === name && meta.profile === this.host.profileID ? meta : undefined;
  }
}

const learnedSchema = Type.Object({ version: Type.Literal(1), from: Type.Literal("chats"), name: Type.String(), profile: Type.String(), hash: Type.String(), title: Type.String(),
  chat: Type.Integer(), revision: Type.Integer({ minimum: 1 }), savedAt: Type.String(), uses: Type.Integer({ minimum: 0 }), lastUsedAt: Type.Optional(Type.String()),
  connection: Type.Optional(Type.String()), directed: Type.Optional(Type.Boolean()),
  previous: Type.Optional(Type.Object({ revision: Type.Integer(), title: Type.String(), savedAt: Type.String(), hash: Type.String(), directed: Type.Optional(Type.Boolean()) })) });
export function metaOf(text: string | undefined): LearnedMeta | undefined {
  if (!text) return undefined;
  try { const value = JSON.parse(text) as unknown; return Value.Check(learnedSchema, value) ? value as LearnedMeta : undefined; } catch { return undefined; }
}
const bodyOf = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
export { skillNoteKind, skillNoteOf, type SkillNote };

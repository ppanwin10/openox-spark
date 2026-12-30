/** Decision 0303: what the assistant itself has typed into an app and not sent yet, by the control it went into. What the person allowed on a card is for these words. What they have written there themselves goes only when they
 * say so, and so does whatever can't be read. */
export type Control = { role: string; label: string };
/** `letters`: how many there are in all of its text, without spaces; `value` is its beginning. */
type Field = Control & { value?: string; letters?: number };
/** A turn of a chat, and how often someone else had used the computer by then. */
export type Moment = { chat: number; turn: object; epoch: number };
/** `drafts`: what may stand there when it is sent, the message first. "other": it holds more than that. "unreadable": there is nothing to compare. */
export type Judged = { drafts: string[]; /** The boxes the Mac app has found beside the button, to look at once more. */ boxes?: string } | "other" | "unreadable";

const keyOf = ({ role, label }: Control) => `${role} ${label}`;
/** As much of a control's text as the Mac app gives in a look. */
const shownLength = 500;
const search = /\b(?:search|filter|find)\b|搜索|查找|筛选/i;
/** Words without spaces and invisible marks, with quotes, dashes and dots as they are typed: an app may put its own there. The Mac app compares in the same way (`SendCheck`). */
export const bare = (text: string) => text.normalize("NFC").replace(/[\s\u200b\ufeff\u2060]+/gu, "").replace(/[“”„]/g, "\"").replace(/[‘’]/g, "'").replace(/[-–—]+/g, "-").replace(/…/g, "...");
/** What the assistant typed into one box, piece by piece. The box may hold all of it, or the last of it where it was emptied in between. */
export const endings = (pieces: readonly string[]) => pieces.map((_, index) => pieces.slice(index).join(""));
/** Whether a control holds just these words. Of many, the look has the beginning and how many there are. */
const same = ({ value = "", letters }: Field, typed: string) => {
  const seen = bare(value), meant = bare(typed);
  return !!seen && (seen === meant || value.length >= shownLength && meant.startsWith(seen) && (letters === undefined || letters === meant.length));
};

export class OwnWords {
  /** By the app. */
  private readonly typed = new Map<number, { now: Moment; at: number; fields: Map<string, string[]>; last: string }>();
  /** Decision 0308: what a chat has typed in an app that doesn't say where the keyboard is, and not sent. */
  private readonly unseen = new Map<number, { chat: number; text: string }>();
  /** What one chat has typed isn't another one's to send. */
  private of(pid: number, chat: number, always = false) { const typed = this.typed.get(pid); return typed?.now.chat === chat && (always || Date.now() - typed.at < 600_000) ? typed : undefined; }
  /** Decision 0308: the app in which this chat has typed something that hasn't gone out yet, however long ago. What it looks for isn't a message. */
  unsent(chat: number) {
    for (const [pid, { now, fields }] of this.typed) if (now.chat === chat && [...fields].some(([where, pieces]) => !where.startsWith("AXSearchField") && !search.test(where) && pieces.some(bare))) return pid;
    return [...this.unseen].find(([, by]) => by.chat === chat)?.[0];
  }
  /** What it has typed last into one box there. */
  words(chat: number, pid: number) { const typed = this.of(pid, chat), blind = this.unseen.get(pid); return typed?.fields.get(typed.last)?.join("") ?? (blind?.chat === chat ? blind.text : undefined); }
  /** The person has said no: to what stands in this app, or by stopping this chat to all it has typed. */
  forget(where: { pid: number } | { chat: number }) {
    for (const [pid, { now }] of this.typed) if ("pid" in where ? pid === where.pid : now.chat === where.chat) this.typed.delete(pid);
    for (const [pid, by] of this.unseen) if ("pid" in where ? pid === where.pid : by.chat === where.chat) this.unseen.delete(pid);
  }

  /** After a step. `focus`: the control that has the keyboard now, which is where the words went. */
  note(pid: number, now: Moment, step: { action: string; key: string; text: string; sent: boolean }, focus: Control | undefined) {
    const before = this.of(pid, now.chat);
    if (step.sent) { this.typed.delete(pid); this.unseen.delete(pid); return; }
    if (step.action === "type") {
      this.typed.delete(pid);
      if (!focus) { const blind = this.unseen.get(pid); this.unseen.set(pid, { chat: now.chat, text: `${blind?.chat === now.chat ? blind.text : ""}${step.text}` }); return; }
      const fields = before?.fields ?? new Map<string, string[]>(), last = keyOf(focus);
      fields.set(last, [...fields.get(last) ?? [], step.text]);
      this.typed.set(pid, { now, at: Date.now(), fields, last });
      // The app that was typed into longest ago makes room.
      if (this.typed.size > 30) this.typed.delete(this.typed.keys().next().value!);
    } else if (step.action === "press" && before && !/^(?:(?:Shift|Alt|Option)\+Enter|(?:Shift\+)?Tab|Escape|Home|End|Page\w+|(?:\w+\+)*Arrow\w+)$/.test(step.key)) {
      // A key that may have changed what stands there: only what is typed after it counts.
      before.fields.delete(focus ? keyOf(focus) : before.last);
    }
  }

  /** Whether this step sends the assistant's own words and nothing else. `one`: Return sends what the control with the focus holds, which is then the only field. A button may send what any box beside it holds, and another key what any
   * of the window does; `fields` are those.
   * That someone has used the computer since changes nothing about words that still stand there alone. Undefined where nothing stands there that could be sent. `always`: not to send them but to take them out, so it doesn't matter when they were typed. */
  judge(pid: number, now: Moment, fields: Field[], one: boolean, always = false): Judged | undefined {
    const typed = this.of(pid, now.chat, always), boxes = one ? fields.slice(0, 1) : fields.filter(field => !search.test(field.label));
    const filled = boxes.filter(field => bare(field.value ?? "")), own = [...typed?.fields.values() ?? []].flatMap(endings);
    // It has typed there in this turn, nobody else was at the computer, and nothing of it is to be seen.
    if (!filled.length) return !boxes.length || typed?.now.turn === now.turn && typed.now.epoch === now.epoch && own.some(bare) ? "unreadable" : undefined;
    const words = endings(typed?.fields.get(one ? keyOf(filled[0]!) : typed.last) ?? []).find(text => filled.some(field => same(field, text)));
    const drafts = words === undefined ? [] : one ? [words] : [words, ...filled.map(field => own.find(text => same(field, text)))];
    return drafts.length && drafts.every(text => text !== undefined) ? { drafts: [...new Set(drafts as string[])] } : "other";
  }
}

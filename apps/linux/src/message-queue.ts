import { chmod, readFile, rename, writeFile } from "node:fs/promises";

/** Decision 0098: how many messages may wait in one chat. */
export const waitingLimit = 5;
/** A guard on memory only: far above what a person has waiting. */
const most = 1_000;
const textLimit = 100_000;
/** How long a message taken back with Cancel can be asked for again. */
const cancelledFor = 5 * 60_000;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const queueID = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
export const queueRouteKey = (route: { provider: string; connectionId?: string; modelId: string; thinkingLevel?: string }) =>
  JSON.stringify([1, route.provider, route.connectionId, route.modelId, route.thinkingLevel ?? "off"]);

export interface QueuedMessage {
  /** Made by the client, so a repeated request is the same message. */
  id: string;
  chat: number;
  text: string;
  files: string[];
  at: number;
  /** The person's time zone when they sent it. */
  zone?: string;
  /** It came through the relay (decision 0084). */
  relayed: boolean;
  route?: string;
  /** A stop came first: it is not sent, and a device puts it back in the box. */
  held?: true;
  /** Decision 0120: it is meant for the run of this request, which reads it at its next step. It is handed over only while that run works; otherwise it waits like any message (the mark is not kept across a restart: no run survives one). */
  steer?: string;
  checkedFor?: string;
  speech?: true;
}

/** Decision 0098: the messages the person sent while a chat was working, in the order sent. Kept in a small file beside host.json, so a restart does not lose them. A file that cannot be read
 * is not read as an empty one: `damaged` is set, nothing is written over it and nothing is queued until a person has looked at it. */
export class MessageQueue {
  private items: QueuedMessage[] = [];
  /** Ids sent or taken back lately, so that a request repeated after the message went is not queued again. */
  private readonly lately = new Map<string, number>();
  /** What a Cancel took back, for a few minutes (memory only). */
  private readonly cancelled = new Map<string, { item: QueuedMessage; at: number; caller?: string }>();
  private readonly handingOver = new WeakSet<QueuedMessage>();
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string | undefined;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  damaged = false;
  private constructor(file: string | undefined, profile: string, warn: (message: string) => void) {
    this.file = file;
    this.profile = profile;
    this.warn = warn;
  }

  /** Nothing is read or written: with the gate off no message waits. */
  static unused() { return new MessageQueue(undefined, "", () => {}); }

  static async open(file: string, profile: string, warn: (message: string) => void) {
    const queue = new MessageQueue(file, profile, warn);
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null);
    if (raw === undefined) return queue;
    let stored: any;
    try { if (raw === null) throw new Error("it could not be read"); stored = JSON.parse(raw); }
    catch (error) {
      queue.damaged = true;
      warn(`the record of messages waiting for a chat (${file}) is damaged, so none is queued until it is looked at: ${error instanceof Error ? error.message : String(error)}`);
      return queue;
    }
    // Chat numbers belong to one Profile; another Profile's messages mean nothing here.
    if (stored?.format === 1 && stored.profile === profile && Array.isArray(stored.items)) {
      for (const item of stored.items) {
        if (queue.items.length >= most) break;
        const valid = item && typeof item === "object" && queueID(item.id) && Number.isSafeInteger(item.chat) && item.chat >= 0 && typeof item.text === "string" && item.text.length <= textLimit
          && Array.isArray(item.files) && item.files.length <= 10 && item.files.every((path: unknown) => typeof path === "string" && path.length <= 1_000)
          && typeof item.at === "number" && Number.isFinite(item.at) && typeof item.relayed === "boolean" && (item.zone === undefined || typeof item.zone === "string" && item.zone.length <= 100);
        if (valid && !queue.items.some(known => known.id === item.id) && queue.list(item.chat).length < waitingLimit) {
          const invalidRoute = item.route !== undefined && (typeof item.route !== "string" || !item.route);
          const held = invalidRoute || item.checkedFor && item.steer || item.held === true && !(item.route && item.resumeOnRoute === true);
          queue.items.push({ id: item.id, chat: item.chat, text: item.text, files: [...item.files], at: item.at, ...item.zone ? { zone: item.zone } : {}, relayed: item.relayed,
            ...queueID(item.checkedFor) ? { checkedFor: item.checkedFor } : {},
            ...item.route && !invalidRoute ? { route: item.route } : {}, ...held ? { held: true as const } : {} });
        }
      }
    }
    return queue;
  }

  list(chat: number) { return this.items.filter(item => item.chat === chat); }
  has(chat: number) { return this.items.some(item => item.chat === chat); }
  chats() { return [...new Set(this.items.map(item => item.chat))]; }
  get(id: string) { return this.items.find(item => item.id === id); }
  /** Whether this id was queued and has since gone, or is still waiting: the same request again is not a new message. */
  known(id: string) { return this.lately.has(id) || this.items.some(item => item.id === id); }
  full(chat: number) { return this.list(chat).length >= waitingLimit; }

  add(item: QueuedMessage) {
    if (this.damaged) throw new Error("The record of waiting messages is damaged");
    if (this.full(item.chat) || this.items.length >= most) throw new Error("Too many messages are waiting");
    this.items.push(item);
    this.persist();
  }

  /** The next one to send: the oldest not held. */
  next(chat: number) { return this.list(chat).find(item => !item.held && !item.speech && !(item.checkedFor && item.steer)); }

  /** Decision 0120: what is waiting for the run of this request, oldest first, not held. */
  steers(chat: number, run: string) { return this.list(chat).filter(item => !item.held && item.steer === run); }

  beginSteer(item: QueuedMessage) {
    if (item.held || this.get(item.id) !== item || this.handingOver.has(item)) return false;
    this.handingOver.add(item);
    return true;
  }

  endSteer(item: QueuedMessage) { this.handingOver.delete(item); }

  /** Remove one (sent, or taken back). */
  take(id: string) {
    const at = this.items.findIndex(item => item.id === id);
    if (at < 0) return undefined;
    const [item] = this.items.splice(at, 1);
    this.remember(id);
    this.persist();
    return item;
  }

  /** Cancel: the message is removed, and its words are kept for a few minutes so that a lost answer does not lose them (asking again returns the same). */
  cancel(id: string, caller?: string) {
    const waiting = this.get(id);
    if (waiting && this.handingOver.has(waiting)) return undefined;
    const item = this.take(id);
    if (!item) return undefined;
    this.cancelled.set(id, { item, at: Date.now(), caller });
    if (this.cancelled.size > 50) this.cancelled.delete(this.cancelled.keys().next().value!);
    return item;
  }
  cancelledItem(id: string, caller?: string) {
    const found = this.cancelled.get(id);
    if (found && Date.now() - found.at > cancelledFor) { this.cancelled.delete(id); return undefined; }
    return found?.item.checkedFor && found.caller !== caller ? undefined : found?.item;
  }

  /** A request that was accepted but did not start: its name is free again, so that the same request can be made once more. */
  forget(id: string) { this.lately.delete(id); }

  /** A message that could not start goes back where it was: first in its chat's line. */
  restore(item: QueuedMessage) {
    const at = this.items.findIndex(entry => entry.chat === item.chat);
    this.items.splice(at < 0 ? this.items.length : at, 0, item);
    this.lately.delete(item.id);
    this.persist();
  }

  /** A request that found the chat free and was sent: remembered so that its repeat does not go twice. */
  remember(id: string) {
    this.lately.set(id, Date.now());
    if (this.lately.size > 200) this.lately.delete(this.lately.keys().next().value!);
  }

  /** A stop came: what waits is kept but not sent. Returns how many were held. */
  hold(chat: number, correctionsFor?: string) {
    let held = 0;
    for (const item of this.items) {
      if (item.chat !== chat || item.held || correctionsFor !== undefined && (!item.checkedFor || item.steer !== correctionsFor)) continue;
      item.held = true;
      held++;
    }
    if (held) this.persist();
    return held;
  }

  /** The held ones, removed, in order. */
  takeHeld(chat: number) {
    const taken = this.items.filter(item => item.chat === chat && item.held && !item.checkedFor && !item.speech && !this.handingOver.has(item));
    if (!taken.length) return taken;
    this.items = this.items.filter(item => !taken.includes(item));
    for (const item of taken) this.remember(item.id);
    this.persist();
    return taken;
  }

  /** The chat is gone. */
  drop(chat: number) {
    if (!this.has(chat)) return;
    this.items = this.items.filter(item => item.chat !== chat);
    this.persist();
  }

  /** Decision 0105 (step 4, 4b): another chat took this one's place (an Undo's fork): what waits goes there, in order. */
  move(from: number, to: number) {
    if (!this.has(from)) return;
    for (const item of this.items) if (item.chat === from) item.chat = to;
    this.persist();
  }

  /** Data controls › Reset. */
  clear() {
    this.items = [];
    this.lately.clear();
    this.cancelled.clear();
    this.persist();
  }

  flush() { return this.saving; }

  private persist() {
    if (!this.file || this.damaged) return;
    const items = this.items.filter(item => !item.speech).map(item => item.checkedFor && item.steer ? { ...item, held: true }
      : item.route && !item.held ? { ...item, held: true, resumeOnRoute: true } : item);
    const file = this.file, body = JSON.stringify({ format: 1, profile: this.profile, items });
    this.saving = this.saving.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    }).catch(error => this.warn(`the messages waiting for a chat could not be saved: ${error instanceof Error ? error.message : String(error)}`));
  }
}

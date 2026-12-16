import { answerableOffline, chatFields, contentRevision, FileError, libraryInput, memoryDifference, memoryParts, offlineApprovalAnswers, OxError, spaceDataWriteSchema,
  suggestionText, type CardAnswer, type MemoryAnswer, type OfflineCard, type PromptResponse } from "@openox/agent/linux";
import { editOrderEnabled, keptWritesEnabled, offlineEditsEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import type { ChatSeen, VMFactory, VMRoute } from "./context";
import { applyKeptWrite, type KeptWrite } from "./library";

/** Decision 0105 (step 3, 3a): what each kind of change a device makes without the Host may set: a to-do's title, done, due date and reminder; a goal's
 * title, outcome and done; and a new one's notes. 3b: memory, as the text the device started from and its own. 3c: a card's answer, in its chat: an
 * option, a form's values, or Cancel. 3d: a chat's title, pin, archive and recall (not its model, which names one of the Host's providers). 3e: a to-do's,
 * a goal's or a side chat's delete, with what the Host's question showed once the person says delete it anyway (`confirmed`), and for a chat what the device
 * saw of it (`seen`). Anything else (security settings, keys, sign-ins, permissions, other deletes) waits for the Host itself. Decision 0107 (2d-3): with
 * kept writes, a kept Space page's save (its Space is the item): its slot and data, the Host's revision it was made on, what it was made for (the page's
 * entry hash, the grant and the data file) and, once the person allowed it on the device, the digest the Host asked with. */
const takes: Record<string, readonly string[]> = {
  "todo.create": ["title", "notes", "dueAt", "timeZone"], "todo.update": ["title", "completed", "dueAt", "timeZone"], "todo.delete": ["confirmed"],
  "goal.create": ["title", "outcome", "notes"], "goal.update": ["title", "outcome", "completed"], "goal.delete": ["confirmed"], "memory.text": ["base", "text"],
  "card.answer": ["chat", "card", "answer", "values", "cancel"], "chat.update": chatFields, "chat.delete": ["seen", "confirmed"],
  "space.write": ["slot", "data", "base", "page", "grant", "file", "allow"],
};
const taken = (kind: string) => Object.hasOwn(takes, kind) && (kind !== "space.write" || keptWritesEnabled()) ? takes[kind] : undefined;
/** Decision 0105 (step 3, 3e): a chat as a device saw it (`ChatSeen`): its last activity (none: null), title, pin, archive and recall. */
const seenChat = (value: unknown): value is ChatSeen => record(value) && Object.keys(value).length === 5 && (value.lastActivity === null || typeof value.lastActivity === "number"
  && Number.isFinite(value.lastActivity)) && typeof value.title === "string" && value.title.length <= 1_000 && [value.favorite, value.archived, value.recall].every(flag => typeof flag === "boolean");
/** Decision 0105 (step 3, 3c): why a device's answer to this card isn't taken (undefined: it is): the card isn't one a device may answer without the Host
 * (`answerableOffline`: only the agent's own questions and listed approvals), or the answer isn't one its listed action lets a device give (never Always
 * approve or a hand-off's; for a schedule's create, not Approve for this task). */
const refusal = (card: OfflineCard, answer: unknown) => !answerableOffline(card) ? "This card waits for the Host itself."
  : card.kind === "approval" && !(typeof answer === "string" && offlineApprovalAnswers(card).includes(answer))
    ? `Only ${offlineApprovalAnswers(card).join(", ")} can answer this without the Host.` : undefined;
/** As much memory as MEMORY.md takes (512 KB, as UTF-8). */
const memoryLimit = 512 * 1024, bytes = (text: string) => new TextEncoder().encode(text).length;
type Change = { id: string; kind: string; item?: string; revision?: number; at: number; fields: Record<string, unknown> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
/** An update (and 3e, a delete) names its item and the revision it was made on; 3d: a chat's, its id and no revision (a chat has none); 2d-3: a kept page's
 * save, its Space and no revision. */
const named = (value: Record<string, unknown>) => value.kind === "chat.update" || value.kind === "chat.delete"
  ? typeof value.item === "string" && /^(?:0|[1-9][0-9]{0,15})$/.test(value.item) && value.revision === undefined
  : value.kind === "space.write" && keptWritesEnabled() ? typeof value.item === "string" && uuid.test(value.item) && value.revision === undefined
  : !/\.(?:update|delete)$/.test(String(value.kind)) || typeof value.item === "string" && uuid.test(value.item) && Number.isSafeInteger(value.revision) && (value.revision as number) >= 1;
function read(value: unknown): Change {
  if (editOrderEnabled() && record(value) && value.at === undefined && (value.kind === "chat.update" || value.kind === "goal.update" || value.kind === "todo.update")) {
    value = { ...value, at: 0 };
  }
  if (!record(value) || typeof value.id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.id) || typeof value.kind !== "string" || value.kind.length > 40
    || typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0 || !record(value.fields) || !named(value)) {
    // Its own code: a device drops a change only on the Host's word that it can't be read (any other 400 may be a proxy's, and the change waits).
    throw new HTTPError(400, "Send one change: its id, kind, time and fields, and for an update or a delete the item's id and the revision it was made on.", "invalid_change");
  }
  return value as Change;
}

/** Decision 0105 (step 3, 3a): POST /api/changes/apply applies one change a device made without the Host, once, and answers what it did: applied, merged
 * (the item had moved on: each field applied only where the device's time is the latest), gone (the item was deleted), kept (3b: memory changed on both),
 * ended (3c: the card no longer waits), asks (3e: a delete of something changed since the device saw it, not made until the person says delete it anyway)
 * or refused, and why. Devices hear of it as of any change to a to-do, a goal, memory or a chat. */
export const offlineEditsModule: VMFactory = context => {
  if (!offlineEditsEnabled()) return {};
  /** Decision 0105 (step 3, 3b): the device's whole text, kept as a file the Files page shows when Review can't take its lines, named for the device and the
   * change's time (the Host's clock) ("Memory from QA phone, 12-12 15.40.md"); longer than a Profile text file takes, in parts ("… (part 2).md"). Another
   * change's files of those names are kept (" (2)"); this change's (the same text, written before its answer was kept) are used again. */
  const memoryFile = async (change: Change, device: string, text: string) => {
    const profile = context.profile(), date = new Date(Math.min(change.at, Date.now())), pad = (value: number) => String(value).padStart(2, "0");
    const named = `Memory from ${device.replace(/[\x00-\x1f\x7f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim() || "another device"}, ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`;
    const parts = memoryParts(text);
    for (let copy = 1; copy <= 50; copy++) {
      const paths = parts.map((_, at) => `${named}${copy > 1 ? ` (${copy})` : ""}${at ? ` (part ${at + 1})` : ""}.md`);
      const existing = await Promise.all(paths.map(async path => {
        try { return (await profile.textSnapshot(path)).text; }
        catch (error) { if (error instanceof FileError && error.code === "not_found") return null; throw error; }
      }));
      if (existing.some((found, at) => found !== null && found !== parts[at])) continue;
      for (const [at, path] of paths.entries()) if (existing[at] === null) await profile.writeFile(path, parts[at]!);
      if (existing.includes(null)) context.emit({ type: "library" });
      return { file: paths[0]!, ...parts.length > 1 ? { parts: parts.length } : {} };
    }
    throw new OxError("unavailable", "Memory from this device couldn't be saved as a file.");
  };
  /** Decision 0105 (step 3, 3b): memory changed on a device without the Host, compared as text, not revisions. MEMORY.md still as the device started from
   * (`base`) takes the device's text, and one that has it already is left as it is (applied). One changed meanwhile stays as it is (kept): each entry the
   * device added or changed becomes an ordinary memory suggestion naming the device (its key the change's id with the entry, so none is made twice), when
   * Review can take them all; otherwise none is made (or, Review filling up as they're made, no more), and the device's whole text is kept as a file. The
   * answer says how many went to Review, how many the device removed that stay, how many were cut to fit, and the file. One at a time. */
  let memoryChain: Promise<unknown> = Promise.resolve();
  const memory = (change: Change, owner: string | undefined) => {
    const next = memoryChain.then(() => memoryOnce(change, owner));
    memoryChain = next.catch(() => {});
    return next;
  };
  const memoryOnce = async (change: Change, owner: string | undefined): Promise<MemoryAnswer> => {
    const { base, text } = change.fields as { base: string; text: string };
    const profile = context.profile(), key = contentRevision(change.id), answered = await profile.offlineMemory.answered(key);
    if (answered) return answered;
    let answer: MemoryAnswer | undefined;
    for (let attempt = 0; !answer; attempt++) {
      const current = await profile.memorySnapshot();
      if (current.text === text) answer = { result: "applied" };
      else if (current.text === base) {
        try { await profile.writeFile("MEMORY.md", text, current.text); }
        catch (error) {
          // Changed at the computer just now: decided again on what it is now.
          if (error instanceof FileError && error.code === "invalid" && attempt < 3) continue;
          throw error;
        }
        context.emit({ type: "settings" }); context.emit({ type: "review" });
        answer = { result: "applied" };
      } else {
        const { added, removed } = memoryDifference(base, text, current.text), review = profile.review;
        const device = await context.deviceName?.(owner ?? "") ?? "another device", reason = `Changed on ${device} while away`;
        const keyOf = (entry: string) => `offline-memory:${contentRevision(`${change.id}\n${entry}`)}`;
        let made = 0, cut = 0, full = !await review.room(added.map(keyOf));
        for (const entry of full ? [] : added) {
          const suggestion = suggestionText(entry);
          try {
            await review.create({ data: { type: "memory", text: suggestion, classification: "explicit" }, reason }, keyOf(entry), { kind: "manual", conversationId: null });
          } catch (error) {
            // Review filled up as they were made: no more.
            if (error instanceof OxError && error.code === "limit_exceeded") { full = true; break; }
            // Made already for this change before its answer was kept (since deleted, or the device renamed): not made again.
            if (!(error instanceof OxError) || error.code !== "conflict") throw error;
          }
          made++;
          if (suggestion !== entry) cut++;
        }
        if (made) context.emit({ type: "review" });
        answer = { result: "kept", review: made, removed, cut, ...full || cut > 0 ? await memoryFile(change, device, text) : {} };
      }
    }
    await profile.offlineMemory.keep(key, answer);
    return answer;
  };
  /** Decision 0105 (step 3, 3c): a card answered on a device without the Host. While its chat still waits on it, the answer is given as the chat's own
   * respond route gives it (applied); otherwise nothing is given (ended), and the answer says what the chat records: the card's answer, if it was answered
   * (at the Mac, or on another device), or nothing (the request stopped or ended, the Host restarted). Each change is answered once: sent again, as the
   * first time. One at a time. */
  let cardChain: Promise<unknown> = Promise.resolve();
  const cardAnswer = (change: Change, request: Request, response: PromptResponse) => {
    const next = cardChain.then(() => cardOnce(change, request, response));
    cardChain = next.catch(() => {});
    return next;
  };
  const cardOnce = async (change: Change, request: Request, response: PromptResponse): Promise<CardAnswer | { result: "refused"; reason: string }> => {
    const { chat, card } = change.fields as { chat: number; card: string }, profile = context.profile(), key = contentRevision(change.id);
    const answered = await profile.offlineCards.answered(key);
    if (answered) return answered;
    const answer = typeof response === "string" ? response : undefined, waiting = profile.waitingCard(chat, card);
    let done: CardAnswer;
    if (waiting) {
      const reason = refusal(waiting, answer);
      if (reason) return { result: "refused", reason };
      // Decision 0084: an answer that came through the relay makes the chat's work relay work, as the respond route's does.
      context.relayWork?.(request, chat);
      try { context.answerCard!(request, chat, card, response); }
      catch (error) { return { result: "refused", reason: error instanceof Error ? error.message : String(error) }; }
      done = { result: "applied" };
    } else {
      const outcome = await profile.cardOutcome(chat, card), reason = outcome?.card && refusal(outcome.card, answer);
      if (reason) return { result: "refused", reason };
      done = { result: "ended", ...outcome?.answer !== undefined ? { answer: outcome.answer.slice(0, 2_000) } : {} };
    }
    await profile.offlineCards.keep(key, done);
    return done;
  };
  /** Decision 0107 (2d-3): a kept Space page's save, as the library takes it (`applyKeptWrite`). One at a time. */
  let spaceChain: Promise<unknown> = Promise.resolve();
  const keptWrite = (change: KeptWrite) => {
    const next = spaceChain.then(() => applyKeptWrite(context, change));
    spaceChain = next.catch(() => {});
    return next;
  };
  const route: VMRoute = async (request, _url, parts, owner) => {
    if (parts.length !== 1 || parts[0] !== "apply" || request.method !== "POST") throw new HTTPError(404, "Not found");
    // Own keys only: a kind named like an object's property (constructor, __proto__) is no kind. Memory, the text it started from and its own, may be long.
    const change = read(await payload(request, 4 * 1024 * 1024)), allowed = taken(change.kind);
    const refused = (reason: string) => json({ id: change.id, result: "refused", reason });
    if (!allowed) return refused("This change waits for the Host itself.");
    const others = Object.keys(change.fields).filter(field => !allowed.includes(field));
    if (others.length) return refused(`Only ${allowed.join(", ")} can change without the Host, not ${others.join(", ")}.`);
    const todo = change.kind.startsWith("todo."), at = Math.min(change.at, Date.now()), recover = editOrderEnabled();
    const editedAt = recover && change.at > at ? 0 : at;
    const area = todo ? "todos" : change.kind === "memory.text" ? "review" : change.kind === "card.answer" || change.kind.startsWith("chat.") ? "conversation"
      : change.kind === "space.write" ? "library" : "goals";
    if (change.kind === "memory.text") {
      const { base, text } = change.fields;
      if (change.item !== undefined || change.revision !== undefined) return refused("A change to memory names no item.");
      if (typeof base !== "string" || typeof text !== "string") return refused("Send the memory the device started from and its own, as text.");
      if (bytes(base) > memoryLimit || bytes(text) > memoryLimit) return refused("Memory is limited to 512 KB.");
    }
    let response: PromptResponse | undefined;
    if (change.kind === "card.answer") {
      const { chat, card, answer, values, cancel } = change.fields, given = [answer, values, cancel].filter(value => value !== undefined).length;
      if (change.item !== undefined || change.revision !== undefined) return refused("A card's answer names its chat and card, not an item.");
      if (!Number.isSafeInteger(chat) || (chat as number) < 1 || typeof card !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(card)) return refused("Name the chat and its card.");
      if (given !== 1) return refused("Send one answer: an option, a form's values, or cancel.");
      if (answer !== undefined && (typeof answer !== "string" || !answer.trim() || answer.length > 2_000)) return refused("An answer is 1 to 2,000 characters.");
      if (values !== undefined && (!record(values) || Object.keys(values).length > 50 || Object.values(values).some(value => typeof value !== "string" || value.length > 16_384))) {
        return refused("A form's values are text.");
      }
      if (cancel !== undefined && cancel !== true) return refused("Cancel is true or left out.");
      response = cancel === true ? { cancel: true } : values !== undefined ? { values: values as Record<string, string> } : String(answer);
    }
    if (change.kind === "chat.update") {
      const { title, favorite, archived, recall } = change.fields;
      if (!Object.keys(change.fields).length) return refused("Send what changed: the chat's title, pin, archive or recall.");
      if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 200)) return refused("A chat's title is 1 to 200 characters.");
      if ([favorite, archived, recall].some(value => value !== undefined && typeof value !== "boolean")) return refused("Send pin, archive and recall as true or false.");
    }
    if (change.kind === "chat.delete") {
      const { seen, confirmed } = change.fields;
      if (!seenChat(seen) || confirmed !== undefined && !seenChat(confirmed)) return refused("Send the chat as this device saw it: its last activity, title, pin, archive and recall.");
    }
    if ((change.kind === "todo.delete" || change.kind === "goal.delete") && change.fields.confirmed !== undefined
      && (!Number.isSafeInteger(change.fields.confirmed) || (change.fields.confirmed as number) < 1)) return refused("Confirm with the revision the question showed.");
    let kept: KeptWrite | undefined;
    if (change.kind === "space.write") {
      const { slot, data, base, page, grant, file, allow } = change.fields, hash = /^[a-f0-9]{64}$/;
      if (typeof slot !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(slot) || typeof page !== "string" || !hash.test(page) || typeof grant !== "string" || !uuid.test(grant)
        || typeof file !== "string" || !file || file.length > 512 || allow !== undefined && (typeof allow !== "string" || !hash.test(allow))) {
        return refused("Send the Space's slot, and the page's entry, grant and data file it was made for.");
      }
      try { libraryInput(spaceDataWriteSchema, { sourceRevision: base, requestId: change.id, data }); }
      catch (error) { return refused(error instanceof Error ? error.message : String(error)); }
      kept = { id: change.id, space: change.item!, slot, data: data as KeptWrite["data"], base: base as string, page, grant, file, ...typeof allow === "string" ? { allow } : {} };
    }
    try {
      if (kept) {
        const answer = await keptWrite(kept);
        context.logs.info(area, `change space.write ${answer.result}${answer.result === "asks" ? ` reason=${answer.reason}` : ""} space=${kept.space} slot=${kept.slot} by=device`);
        return json({ id: change.id, ...answer });
      }
      if (response !== undefined) {
        const answer = await cardAnswer(change, request, response);
        context.logs.info(area, `change card.answer ${answer.result} conversation=${String(change.fields.chat)} by=device`);
        return json({ id: change.id, ...answer });
      }
      if (change.kind === "chat.update") {
        const chat = Number(change.item), answer = await context.applyChatChange!(chat, contentRevision(change.id), editedAt, change.fields as { title?: string; favorite?: boolean; archived?: boolean; recall?: boolean });
        context.logs.info(area, `change chat.update ${answer.result} conversation=${chat} by=device`);
        return json({ id: change.id, ...answer });
      }
      if (change.kind === "chat.delete") {
        const chat = Number(change.item), answer = await context.applyChatDelete!(chat, contentRevision(change.id), (change.fields.confirmed ?? change.fields.seen) as ChatSeen);
        context.logs.info(area, `change chat.delete ${answer.result} conversation=${chat} by=device`);
        return json({ id: change.id, ...answer });
      }
      if (change.kind === "memory.text") {
        const answer = await memory(change, owner);
        context.logs.info(area, `change memory.text ${answer.result}${answer.result === "kept" ? ` review=${answer.review} removed=${answer.removed} cut=${answer.cut}${answer.file ? " file" : ""}` : ""} by=device`);
        return json({ id: change.id, ...answer });
      }
      const store = todo ? context.profile().todos : context.profile().goals;
      const done = change.kind.endsWith(".create") ? await store.applyCreate(change.id, change.fields, at)
        : change.kind.endsWith(".delete") ? await store.applyDelete(change.id, change.item!, (change.fields.confirmed as number | undefined) ?? change.revision!)
        : await store.applyUpdate(change.id, change.item!, change.revision!, editedAt, change.fields, { recover });
      context.logs.info(todo ? "todos" : "goals", `change ${change.kind} ${done.result} id=${done.item?.id ?? change.item ?? "-"} by=device`);
      if (done.changed && todo) {
        context.emit({ type: "todos" }); context.emit({ type: "notifications" });
        void context.todosChanged?.().catch(error => context.logs.warning("todos", error instanceof Error ? error.message : String(error)));
      } else if (done.changed) context.emit({ type: "goals" });
      if (done.conflicted && !(done.changed && todo)) context.emit({ type: "notifications" });
      return json({ id: change.id, result: done.result, ...done.item ? { item: done.item } : {} });
    } catch (error) {
      if (error instanceof OxError) {
        if (kept && error.code === "conflict") throw new HTTPError(409, error.message, error.code);
        // The Host's own store can't be read now, or (2d-3) a Space's data written uncertainly: the device keeps the change and sends it again later, as it is.
        if (error.code === "unavailable" || error.code === "write_unverified") throw new HTTPError(503, error.message);
        return refused(error.message);
      }
      // Anything else isn't about the change (the disk full, the store failing): the device keeps it and sends it again later. Logged without what it sets.
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      context.logs.warning(area, `change ${change.kind} not applied: ${message.slice(0, 200)} item=${change.item ?? "-"}`);
      throw new HTTPError(503, "This Host can't save changes right now. They'll be sent again.");
    }
  };
  return { routes: { changes: route } };
};

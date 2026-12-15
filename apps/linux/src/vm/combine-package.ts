// Decision 0083 (0068's round 13): This iPhone's side of joining a computer with data. The app reads the package here and sends it to the computer itself:
// - GET  /api/combine/package               the manifest (version 1): the device, the counts, the items, the identity, Tabs, and providers with keys
// - GET  /api/combine/package/chats/:id      one chat as a conversation package
// - GET  /api/combine/package/skills/:name   one of the person's own skills as a .skill package (part 1b)
// - POST /api/combine/package/keys           {providers} -> the keys of the providers the person chose, and only those
// - POST /api/combine/package/reminders      {action: hold | release | moved | return, ids}: a reminder handed to a computer has one owner at a time (W17)
// Part 3b: a computer gives its package too, for Keep a copy (?copy=1 adds each chat's files' size and, for a chat a combine brought that hasn't changed here
// since, the device and chat it came from). A computer never gives its keys, and has no reminders to hold: those two are This iPhone's only.
// Decision 0085 (14b): an away space's package is marked `away` (asleep, since); it lists no keys, Tabs or model: its computer keeps its own.
// Decision 0105 (step 4, 4a-2): with the gate (the app's OX_COMBINE_DIFFERENCE), This iPhone's package asked with ?difference=1 is by difference: its done
// goals and the to-dos whose reminder a computer took are listed too (`completed`, `moved`), each goal and to-do with when each of its dated fields last
// changed on this iPhone (`times`; a to-do's time as `due`). The app asks so only of a computer whose GET /api/combine says `difference`. Not for an away
// space's package (which 4d keeps whole), nor a computer's.
// 4b: asked with ?difference=1&chats=1 (of a computer whose `difference` lists `chats`), each chat says where it is: the entry ending its last whole turn
// (`upTo`), its turns, and when its title, pin, archive and recall last changed (`times`, from ox.chats.edits, which the core keeps with the gate). And a
// chat's package is given by entry: GET /api/combine/package/chats/:id?after=E&upTo=F answers only its turns from the entries after E up to F (without
// `after`, the whole chat up to F), each turn naming its last entry, read whole; F cuts it even if the chat went on since; an entry not in the chat is 409
// `mark_missing`. Without the gate, or for an away space, `after` and `upTo` are refused.
// 4c: asked with &merges= (the kinds both the app and a computer whose `difference` lists `skills` or `identity` merge by difference), the manifest says so
// (`merges`), so that computer merges by difference only those.
// Decision 0117 (4d): POST /api/combine/package/memory {sources, revision}, on an away space's core with the gate: after a return, the app removes from the
// space's memory every line that maps to one of these sources (the package's own key for a line, which folds lines differing only in case, spacing or
// Unicode form into one), as whole lines, while the memory is the revision it sent; once none of them is left, it's answered as done whatever the revision.
import { defaultAgentName, defaultSoul } from "@openox/agent/linux";
import { conversationPackageType, exportConversation } from "../conversation-package";
import { join } from "node:path";
import { phoneDifferenceEnabled, phoneHostEnabled, readJSON } from "../config";
import { HTTPError, json, payload } from "../http";
import { combineVersion, differenceKinds, fingerprintOf, memoryID, memoryLine, memoryLines, normalize, skillFingerprint, type DeviceKind, type ManifestItem,
  type Manifest } from "./combine-format";
import type { VMContext, VMFactory } from "./context";
import { isLocalSkillName, profileSkillNames, resolveSkill } from "./skills-files";
import { encodeSkillPackage } from "./skills-package";

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
/** What the person set for the agent: a name of their own, a SOUL other than the one OpenOx starts with (written by them, or by the agent with their
 * approval), a description. Only these ever replace what another device has. */
export const nameSetUp = (name: string) => normalize(name) !== normalize(defaultAgentName);
export const soulSetUp = (text: string | null | undefined): text is string => typeof text === "string" && text.trim() !== defaultSoul.trim();
export const descriptionSetUp = (text: string | null | undefined): text is string => typeof text === "string" && !!text.trim();
/** The agent's SOUL and description (Identity.md) as they are, each null when there's none. */
export async function agentDocuments(context: VMContext) {
  const profile = context.profile();
  const soul = await profile.soulSnapshot().catch(() => ({ text: null, revision: "missing", exists: false }));
  const document = await profile.identity.document().catch(() => ({ exists: false, text: null, revision: "missing" }));
  return { soul: soul.exists ? soul.text : null, soulRevision: soul.revision, description: document.exists ? document.text : null, descriptionRevision: document.revision };
}
/** One of the person's own skills (the Profile's), never a bundled or a repository's one. */
const ownSkill = async (context: VMContext, name: string) => {
  const skill = isLocalSkillName(name) ? await resolveSkill(context, name).catch(() => undefined) : undefined;
  return skill?.owner.kind === "profile" ? skill : undefined;
};

/** The size of what's under a folder of the Profile's files (a chat's: conversations/{id}). */
const folderBytes = async (profile: ReturnType<VMContext["profile"]>, path: string, depth = 0): Promise<number> => {
  if (depth > 8) return 0;
  let total = 0;
  for (const entry of await profile.listFiles(path).catch(() => [])) total += entry.kind === "directory" ? await folderBytes(profile, entry.path, depth + 1) : entry.size;
  return total;
};

/** Builds the manifest from this Host's own data: This iPhone's for Combine, or (part 3b, `copy`) a computer's for Keep a copy. `difference` (decision 0105,
 * step 4, 4a-2): This iPhone's by difference; `chats` (4b): with where each chat is; `merges` (4c): the kinds both sides merge by difference. */
export async function packageManifest(context: VMContext, device: { name: string; kind: DeviceKind }, copy = false, difference = false, chats = false,
  merges?: string[]): Promise<Manifest> {
  const profile = context.profile(), items: ManifestItem[] = [];
  // The chats a combine brought (from its import's ledger): the device and its own chat, and the chat as it came, so one that went on here isn't taken for it.
  type Brought = { device: string; source: string; title: string; lastActivity: number | null; adopted?: string };
  type Stored = { state: string; device: { host: string };
    ledger: ({ kind: string; source?: string; conversation?: number; title?: string; lastActivity?: number | null; adopted?: string })[] };
  const brought = new Map<number, Brought>();
  if (copy) for (const record of Object.values((await readJSON<{ imports?: Record<string, Stored> }>(join(context.paths.state, "combine-imports.json"), {})).imports ?? {})) {
    if (record.state !== "committed") continue;
    for (const entry of record.ledger) if (entry.kind === "chat" && typeof entry.conversation === "number" && entry.source) {
      brought.set(entry.conversation, { device: record.device.host, source: entry.source, title: entry.title ?? "", lastActivity: entry.lastActivity ?? null,
        ...entry.adopted ? { adopted: entry.adopted } : {} });
    }
  }
  for (let cursor: Parameters<ReturnType<VMContext["profile"]>["list"]>[1] | undefined, guard = 0; guard < 200; guard++) {
    const page = await profile.list(100, cursor);
    for (const chat of page.items) {
      // Temporary chats and background checks aren't the person's to move; a chat with no message has nothing in it.
      if (chat.temporary || chat.background || chat.lastActivity === null) continue;
      // Unchanged here since it came: as its import recorded it, or (past the import's Undo window) by the digest kept instead.
      const came = brought.get(chat.id), unchanged = !!came && (came.adopted !== undefined ? came.adopted === fingerprintOf([chat.title, chat.lastActivity])
        : came.title === chat.title && came.lastActivity === chat.lastActivity), from = unchanged ? came : undefined;
      const place = chats ? await profile.packagePlace(chat.id) : undefined, times = chats ? await profile.chatEdits.times(chat.id) : {};
      items.push({ kind: "chat", id: `chat:${chat.createdAt}:${chat.id}`, fingerprint: fingerprintOf([chat.title, chat.lastActivity]), title: chat.title,
        lastActivity: chat.lastActivity, ...chat.mainChat ? { mainChat: true as const } : {}, ...chat.favorite ? { favorite: true as const } : {},
        ...chat.archived ? { archived: true as const } : {}, ...chat.recallOff ? { recallOff: true as const } : {},
        ...copy ? { bytes: await folderBytes(profile, `conversations/${chat.id}`) } : {}, ...from ? { from: { device: from.device, source: from.source } } : {},
        ...place ? { upTo: place.upTo, turns: place.turns } : {}, ...Object.keys(times).length ? { times } : {} });
    }
    cursor = page.next;
    if (!cursor) break;
  }
  const memory = (await profile.memorySnapshot()).text ?? "";
  for (const text of new Map(memoryLines(memory).map(line => [memoryID(line), line])).values()) {
    // As written: a line too long for a suggestion is listed by the computer as not moved, never cut short.
    items.push({ kind: "memory", id: memoryID(text), fingerprint: fingerprintOf(text), text });
  }
  // By difference, when each field last changed here (notes aren't dated: a computer adds their new lines).
  const goalTimes = difference ? await profile.goals.fieldTimes() : undefined, todoTimes = difference ? await profile.todos.fieldTimes() : undefined;
  for (const goal of (await profile.goals.list()).filter(goal => difference || !goal.completed)) {
    const times = goalTimes?.get(goal.id);
    items.push({ kind: "goal", id: `goal:${goal.id}`, fingerprint: fingerprintOf([goal.title, goal.outcome, goal.notes ?? ""]), title: goal.title, outcome: goal.outcome,
      ...goal.notes ? { notes: goal.notes } : {}, ...goal.category ? { category: goal.category } : {}, ...goal.completed ? { completed: true as const } : {},
      ...times ? { times: { title: times.title, outcome: times.outcome, completed: times.completed } } : {} });
  }
  const moved = new Set(context.settings().phoneMovedReminders ?? []);
  for (const todo of await profile.todos.list()) {
    if (moved.has(todo.id) && !difference) continue;
    const times = todoTimes?.get(todo.id);
    items.push({ kind: "todo", id: `todo:${todo.id}`, fingerprint: fingerprintOf([todo.title, todo.notes ?? "", todo.dueAt, todo.completed]), title: todo.title,
      ...todo.notes ? { notes: todo.notes } : {}, dueAt: todo.dueAt, timeZone: todo.timeZone, completed: todo.completed, ...moved.has(todo.id) ? { moved: true as const } : {},
      ...times ? { times: { title: times.title, completed: times.completed, due: times.dueAt } } : {} });
  }
  // The person's own skills, with whether each is on. The steps go separately, as packages.
  const disabled = context.disabledSkills?.() ?? new Set<string>();
  for (const name of await profileSkillNames(profile)) {
    const skill = await ownSkill(context, name);
    if (skill) items.push({ kind: "skill", id: `skill:${name}`, fingerprint: skillFingerprint(skill), name, description: skill.description.slice(0, 8_000), enabled: !disabled.has(name) });
  }
  const identity = await profile.identity.get(), documents = await agentDocuments(context);
  const navigation = context.settings().appNavigation, model = context.defaultModel(), away = context.away?.() ?? null;
  return {
    // The device is its install: every iPhone's core has the same Host ID, and its Profile's ID tells them apart (part 2).
    version: combineVersion, device: { host: `${context.hostID}:${context.settings().profile.id}`, name: device.name, kind: device.kind }, createdAt: new Date().toISOString(),
    identity: { name: identity.name, custom: nameSetUp(identity.name) || soulSetUp(documents.soul) || descriptionSetUp(documents.description),
      soul: soulSetUp(documents.soul) ? documents.soul : null, description: descriptionSetUp(documents.description) ? documents.description : null },
    // A built-in provider's model only: Apple's model (and any other custom endpoint) belongs to this device.
    defaultModel: !away && model && context.providers.builtIn(model.provider)
      ? { provider: model.provider, modelId: model.modelId, ...model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {} } : null,
    tabs: !away && navigation ? [...navigation.tabs] : null, keys: phoneHostEnabled() && !away ? await context.providers.keyedProviders() : [], items,
    ...away ? { away: { asleep: away.cause === "asleep", since: away.since } } : {}, ...difference ? { difference: true as const } : {},
    ...difference && merges ? { merges } : {},
  };
}

const deviceOf = (url: URL) => {
  const kind = url.searchParams.get("kind");
  const name = (url.searchParams.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  const device: DeviceKind = kind === "iPad" || kind === "Mac" ? kind : "iPhone";
  return { name: name || device, kind: device };
};

export const combinePackageModule: VMFactory = (context: VMContext) => {
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>) => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
  const chatID = (value: string) => {
    const match = /^chat:\d+:(\d+)$/.exec(value);
    if (!match) throw new HTTPError(404, "That chat isn't in this package.");
    return Number(match[1]);
  };
  /** Decision 0105 (step 4, 4b): the part of a chat asked for (`after`, `upTo`: entries), only from This iPhone's own core with the gate. */
  const partOf = (url: URL) => {
    const after = url.searchParams.get("after"), upTo = url.searchParams.get("upTo");
    if (after === null && upTo === null) return undefined;
    const entry = (value: string | null) => value !== null && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
    const range = { ...after !== null ? { after: entry(after) } : {}, upTo: entry(upTo) };
    if (!phoneDifferenceEnabled() || context.away?.() || range.upTo === undefined || "after" in range && (range.after === undefined || range.after >= range.upTo)) {
      throw new HTTPError(400, "This package can't be given by entry here.");
    }
    return range as { after?: number; upTo: number };
  };

  /** One owner at a time: held reminders leave the app's list (it unschedules them) and the core doesn't send them; released ones come back; moved ones stay
   * off, until they're returned (after Undo on the computer, which removed its copies). */
  const reminders = (body: unknown) => serial(async () => {
    const value = body as { action?: unknown; ids?: unknown } | null;
    const action = value?.action, ids = value?.ids;
    if (!["hold", "release", "moved", "return"].includes(action as string) || !Array.isArray(ids) || ids.length > 5_000 || !ids.every(id => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))) {
      throw new HTTPError(400, "Choose hold, release, moved or return, with the reminders' ids.");
    }
    const settings = context.settings(), chosen = new Set(ids as string[]);
    // Held before it was due, a reminder hasn't gone off here: the computer sends it. One already due went off here, so the computer keeps it used.
    const todos = action === "hold" ? new Map((await context.profile().todos.list()).map(todo => [todo.id, todo])) : undefined;
    const upcoming = [...chosen].filter(id => { const todo = todos?.get(id); return !!todo && todo.reminder === "pending" && todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now(); });
    const held = new Set(settings.phoneHeldReminders ?? []), moved = new Set(settings.phoneMovedReminders ?? []);
    for (const id of chosen) {
      if (action === "hold") { if (!moved.has(id)) held.add(id); }
      else if (action === "release") held.delete(id);
      else if (action === "return") { held.delete(id); moved.delete(id); }
      else { held.delete(id); moved.add(id); }
    }
    await context.updateSettings({ phoneHeldReminders: [...held].slice(-5_000), phoneMovedReminders: [...moved].slice(-5_000) });
    context.logs.info("combine", `reminders ${action} count=${chosen.size}`);
    // The app is handed the list again, so it unschedules what's held and schedules what's back; the core's own timer reads them again too.
    await context.deviceReminders?.().catch(error => context.logs.warning("combine", `reminders: ${describe(error)}`));
    await context.todosChanged?.().catch(error => context.logs.warning("combine", `reminders: ${describe(error)}`));
    return { action, held: [...held].filter(id => chosen.has(id)).length, moved: [...moved].filter(id => chosen.has(id)).length, ...todos ? { upcoming } : {} };
  });
  /** Decision 0117 (4d): the away space's memory after a return: the lines of these sources go, whole, if the memory is still the revision the app sent. */
  const tidyMemory = (body: unknown) => serial(async () => {
    const value = body as { sources?: unknown; revision?: unknown } | null, sources = value?.sources, revision = value?.revision;
    if (!Array.isArray(sources) || sources.length > 20_000 || !sources.every(source => typeof source === "string" && source.startsWith("memory:")) || typeof revision !== "string") {
      throw new HTTPError(400, "Send the memory's sources and its revision.");
    }
    const profile = context.profile(), current = await profile.memorySnapshot(), text = current.text ?? "", chosen = new Set(sources as string[]);
    const lines = text.split(/\r?\n/), goes = (line: string) => /^\s*[-*]\s+\S/.test(line) && chosen.has(memoryID(memoryLine(line)));
    const removed = lines.filter(goes).length;
    if (!removed) return { removed, revision: current.revision };
    if (current.revision !== revision) throw new HTTPError(409, "This memory changed since it was sent.", "memory_changed");
    await profile.writeFile("MEMORY.md", lines.filter(line => !goes(line)).join("\n"), text);
    context.emit({ type: "settings" });
    context.logs.info("combine", `memory tidied lines=${removed} sources=${chosen.size}`);
    return { removed, revision: (await profile.memorySnapshot()).revision };
  });

  return {
    routes: {
      combine: async (request, url, parts) => {
        if (parts[0] !== "package") throw new HTTPError(404, "Not found.");
        if (request.method === "GET" && parts.length === 1) {
          const copy = url.searchParams.get("copy") === "1";
          // By difference only This iPhone's own (an away space's stays whole, decision 0117), only with the gate, and only when asked: without it, as before.
          const difference = !copy && url.searchParams.get("difference") === "1" && phoneDifferenceEnabled() && !context.away?.();
          const asked = url.searchParams.get("merges"), merges = asked === null ? undefined : differenceKinds.filter(kind => asked.split(",").includes(kind));
          return json(await packageManifest(context, deviceOf(url), copy, difference, difference && url.searchParams.get("chats") === "1", merges));
        }
        if (request.method === "GET" && parts.length === 3 && parts[1] === "chats") {
          const id = chatID(decodeURIComponent(parts[2]!));
          const range = partOf(url);
          const profile = context.profile();
          if (profile.busy(id)) throw new HTTPError(409, "This chat is still working.");
          const { archive } = await exportConversation({ profile, attachedServices: async () => [] }, id, range);
          return new Response(archive, { headers: { "content-type": conversationPackageType, "cache-control": "no-store" } });
        }
        if (request.method === "GET" && parts.length === 3 && parts[1] === "skills") {
          const skill = await ownSkill(context, decodeURIComponent(parts[2]!));
          if (!skill) throw new HTTPError(404, "That skill isn't in this package.");
          return new Response(encodeSkillPackage(skill), { headers: { "content-type": "application/zip", "cache-control": "no-store" } });
        }
        // A computer's keys stay on it, and it holds no reminders for a device: those are This iPhone's only.
        if (request.method === "POST" && !phoneHostEnabled()) throw new HTTPError(404, "Not found.");
        if (request.method === "POST" && parts.length === 2 && parts[1] === "keys") {
          const body = await payload<{ providers?: unknown }>(request);
          const wanted = Array.isArray(body.providers) ? body.providers.filter((value): value is string => typeof value === "string").slice(0, 32) : [];
          const keyed = new Set((await context.providers.keyedProviders()).map(entry => entry.provider)), keys: { provider: string; key: string }[] = [];
          for (const provider of wanted) {
            const key = keyed.has(provider) ? await context.providers.key(provider) : undefined;
            if (key) keys.push({ provider, key });
          }
          // Counts only: keys are never logged.
          context.logs.info("combine", `keys read count=${keys.length}`);
          return json({ keys }, { headers: { "cache-control": "no-store" } });
        }
        if (request.method === "POST" && parts.length === 2 && parts[1] === "reminders") return json(await reminders(await payload(request)));
        if (request.method === "POST" && parts.length === 2 && parts[1] === "memory" && phoneDifferenceEnabled() && context.away?.()) {
          return json(await tidyMemory(await payload(request)));
        }
        throw new HTTPError(404, "Not found.");
      },
    },
  };
};

// Decision 0083 (0068's round 13): This iPhone's side of joining a computer with data. The app reads the package here and sends it to the computer itself:
// - GET  /api/combine/package               the manifest (version 1): the device, the counts, the items, the identity, Tabs, and providers with keys
// - GET  /api/combine/package/chats/:id      one chat as a conversation package
// - GET  /api/combine/package/skills/:name   one of the person's own skills as a .skill package (part 1b)
// - POST /api/combine/package/keys           {providers} -> the keys of the providers the person chose, and only those
// - POST /api/combine/package/reminders      {action: hold | release | moved | return, ids}: a reminder handed to a computer has one owner at a time (W17)
import { defaultAgentName, defaultSoul } from "@openox/agent/linux";
import { conversationPackageType, exportConversation } from "../conversation-package";
import { HTTPError, json, payload } from "../http";
import { combineVersion, fingerprintOf, memoryID, memoryLines, normalize, skillFingerprint, type DeviceKind, type ManifestItem, type Manifest } from "./combine-format";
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

/** Builds the manifest from This iPhone's own data. */
export async function packageManifest(context: VMContext, device: { name: string; kind: DeviceKind }): Promise<Manifest> {
  const profile = context.profile(), items: ManifestItem[] = [];
  for (let cursor: Parameters<ReturnType<VMContext["profile"]>["list"]>[1] | undefined, guard = 0; guard < 200; guard++) {
    const page = await profile.list(100, cursor);
    for (const chat of page.items) {
      // Temporary chats and background checks aren't the person's to move; a chat with no message has nothing in it.
      if (chat.temporary || chat.background || chat.lastActivity === null) continue;
      items.push({ kind: "chat", id: `chat:${chat.createdAt}:${chat.id}`, fingerprint: fingerprintOf([chat.title, chat.lastActivity]), title: chat.title,
        lastActivity: chat.lastActivity, ...chat.mainChat ? { mainChat: true as const } : {}, ...chat.favorite ? { favorite: true as const } : {},
        ...chat.archived ? { archived: true as const } : {}, ...chat.recallOff ? { recallOff: true as const } : {} });
    }
    cursor = page.next;
    if (!cursor) break;
  }
  const memory = (await profile.memorySnapshot()).text ?? "";
  for (const text of new Map(memoryLines(memory).map(line => [memoryID(line), line])).values()) {
    // As written: a line too long for a suggestion is listed by the computer as not moved, never cut short.
    items.push({ kind: "memory", id: memoryID(text), fingerprint: fingerprintOf(text), text });
  }
  for (const goal of (await profile.goals.list()).filter(goal => !goal.completed)) {
    items.push({ kind: "goal", id: `goal:${goal.id}`, fingerprint: fingerprintOf([goal.title, goal.outcome, goal.notes ?? ""]), title: goal.title, outcome: goal.outcome,
      ...goal.notes ? { notes: goal.notes } : {}, ...goal.category ? { category: goal.category } : {} });
  }
  const moved = new Set(context.settings().phoneMovedReminders ?? []);
  for (const todo of await profile.todos.list()) {
    if (moved.has(todo.id)) continue;
    items.push({ kind: "todo", id: `todo:${todo.id}`, fingerprint: fingerprintOf([todo.title, todo.notes ?? "", todo.dueAt, todo.completed]), title: todo.title,
      ...todo.notes ? { notes: todo.notes } : {}, dueAt: todo.dueAt, timeZone: todo.timeZone, completed: todo.completed });
  }
  // The person's own skills, with whether each is on. The steps go separately, as packages.
  const disabled = context.disabledSkills?.() ?? new Set<string>();
  for (const name of await profileSkillNames(profile)) {
    const skill = await ownSkill(context, name);
    if (skill) items.push({ kind: "skill", id: `skill:${name}`, fingerprint: skillFingerprint(skill), name, description: skill.description.slice(0, 8_000), enabled: !disabled.has(name) });
  }
  const identity = await profile.identity.get(), documents = await agentDocuments(context);
  const navigation = context.settings().appNavigation, model = context.defaultModel();
  return {
    // The device is its install: every iPhone's core has the same Host ID, and its Profile's ID tells them apart (part 2).
    version: combineVersion, device: { host: `${context.hostID}:${context.settings().profile.id}`, name: device.name, kind: device.kind }, createdAt: new Date().toISOString(),
    identity: { name: identity.name, custom: nameSetUp(identity.name) || soulSetUp(documents.soul) || descriptionSetUp(documents.description),
      soul: soulSetUp(documents.soul) ? documents.soul : null, description: descriptionSetUp(documents.description) ? documents.description : null },
    // A built-in provider's model only: Apple's model (and any other custom endpoint) belongs to this device.
    defaultModel: model && context.providers.builtIn(model.provider)
      ? { provider: model.provider, modelId: model.modelId, ...model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {} } : null,
    tabs: navigation ? [...navigation.tabs] : null, keys: await context.providers.keyedProviders(), items,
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

  return {
    routes: {
      combine: async (request, url, parts) => {
        if (parts[0] !== "package") throw new HTTPError(404, "Not found.");
        if (request.method === "GET" && parts.length === 1) return json(await packageManifest(context, deviceOf(url)));
        if (request.method === "GET" && parts.length === 3 && parts[1] === "chats") {
          const id = chatID(decodeURIComponent(parts[2]!));
          const profile = context.profile();
          if (profile.busy(id)) throw new HTTPError(409, "This chat is still working.");
          const { archive } = await exportConversation({ profile, attachedServices: async () => [] }, id);
          return new Response(archive, { headers: { "content-type": conversationPackageType, "cache-control": "no-store" } });
        }
        if (request.method === "GET" && parts.length === 3 && parts[1] === "skills") {
          const skill = await ownSkill(context, decodeURIComponent(parts[2]!));
          if (!skill) throw new HTTPError(404, "That skill isn't in this package.");
          return new Response(encodeSkillPackage(skill), { headers: { "content-type": "application/zip", "cache-control": "no-store" } });
        }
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
        throw new HTTPError(404, "Not found.");
      },
    },
  };
};

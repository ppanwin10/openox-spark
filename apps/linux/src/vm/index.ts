import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { folderRequestAction, type FunctionCall, type FunctionHandler, type HostFunctions } from "@openox/agent/linux";
import { HTTPError } from "../http";
import type { VMContext, VMFactory, VMModule, VMRoute } from "./context";
import { repositoryBackend } from "./repository-files";
import { chatLinkReportPath, proactiveAgentEnabled, promptClarityEnabled } from "../config";

export const localRepository = { version: 3, name: "Local", services: [] as string[], skills: [] as string[] };

export function connectedRepositories(directory: string) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== "local" && entry.name !== "bundled" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(entry.name)
      && existsSync(join(directory, entry.name, "repository.json")))
    .map(entry => ({ id: entry.name, directory: join(directory, entry.name) }));
}

async function prepare(context: VMContext) {
  const { paths } = context;
  for (const path of [paths.root, paths.state, paths.browser, paths.repositories, paths.local, paths.scratch]) await mkdir(path, { recursive: true, mode: 0o700 });
  const manifest = join(paths.local, "repository.json");
  if (!existsSync(manifest)) await writeFile(manifest, `${JSON.stringify(localRepository, null, 2)}\n`, { mode: 0o600 });
}

function limitationsFor(handlers: Record<string, FunctionHandler>, extra: string[]) {
  const missing = ([["ox.web.fetch", "fetch web pages"], ["ox.web.search", "search the web"], ["ox.web.browser.navigate", "open browser pages"],
    ["ox.service.invoke", "use website or app services"], ["ox.schedule.create", "schedule future work"]] as const)
    .filter(([name]) => !handlers[name]).map(([, text]) => text);
  const text = [proactiveAgentEnabled() || handlers["ox.skill.update"] || handlers[folderRequestAction] || chatLinkReportPath()
    ? "Use exposed direct JSON tools for routine work. ox.* JavaScript functions remain available inside execute for capabilities without a direct tool; discover their actual contracts first."
    : "Every ox.* function, such as ox.web.fetch, ox.web.search or ox.web.browser.navigate, exists only inside the execute tool's JavaScript and is never a tool of its own: call execute with source such as `return await ox.web.fetch({ purpose: \"Read the page\", url })`.", ...extra];
  if (promptClarityEnabled()) {
    text.push("Never test a tool by asking the person a question. Ask only for a real decision you cannot infer, and recommend one option. Keep required approvals.",
      "Report exactly what ran and what failed. A narrow retry is not a full rerun; a simulation is not an end-to-end test on the person's device.");
    if (handlers["ox.space.create"]) text.push("ox.space.create returns the registered Space. Use that receipt, not another list call to confirm registration. Registration does not prove the page works.");
  }
  if (missing.length) text.push(`This Linux Host cannot ${missing.join(", ")}. When a request needs one of these, say plainly that this Host cannot do it yet and offer what it can do. Do not offer, describe, or imply capabilities this Host lacks.`);
  return text.join(" ");
}

export async function createVM(context: VMContext, factories: readonly VMFactory[]) {
  await prepare(context);
  const repositories: VMModule = {
    mounts: [{ path: "repositories", access: "readWrite", source: { kind: "backend", backend: repositoryBackend({
      bundled: context.paths.bundled, local: context.paths.local, connected: () => connectedRepositories(context.paths.repositories),
    }) } }],
  };
  const modules: VMModule[] = [repositories];
  for (const factory of factories) modules.push(await factory(context));
  const handlers: Record<string, FunctionHandler> = {};
  for (const module of modules) for (const [name, handler] of Object.entries(module.handlers ?? {})) {
    if (handlers[name]) throw new Error(`Duplicate Host function ${name}`);
    handlers[name] = handler;
  }
  const routes: Record<string, VMRoute> = {};
  for (const module of modules) for (const [group, route] of Object.entries(module.routes ?? {})) {
    if (routes[group] || ["health", "session", "pair", "logout", "events", "conversations", "files", "settings", "devices", "pages", "push", "presence", "canvas"].includes(group)) throw new Error(`Duplicate API route ${group}`);
    routes[group] = route;
  }
  const functions: HostFunctions = {
    handlers,
    limitations: limitationsFor(handlers, modules.flatMap(module => module.limitations ?? [])),
    serviceKinds: [...new Set(modules.flatMap(module => module.serviceKinds ?? []))],
    mounts: modules.flatMap(module => module.mounts ?? []),
    requestFolders: modules.find(module => module.requestFolders)?.requestFolders,
    appFiles: modules.find(module => module.appFiles)?.appFiles,
    unavailableSkills: handlers["ox.service.invoke"] ? [] : ["checkout", "evolve"],
    attachedServices: async id => (await Promise.all(modules.map(module => module.attachedServices?.(id) ?? Promise.resolve([])))).flat(),
    conversationRemoved: async id => { await Promise.all(modules.map(module => module.conversationRemoved?.(id))); },
    conversationForked: async (source, fork) => { await Promise.all(modules.map(module => module.conversationForked?.(source, fork))); },
    conversationReplaced: async (source, replacement) => { await Promise.all(modules.map(module => module.conversationReplaced?.(source, replacement))); },
    conversationArchived: async (id, main) => { await Promise.all(modules.map(module => module.conversationArchived?.(id, main))); },
    conversationStopped: async id => { await Promise.all(modules.map(module => module.conversationStopped?.(id))); },
    spaceTask: call => modules.map(module => module.spaceTask?.(call)).find(Boolean),
    goalTask: id => modules.map(module => module.goalTask?.(id)).find(Boolean),
    taskTools: id => modules.map(module => module.taskTools?.(id)).find(Boolean),
    routineTask: id => modules.some(module => module.routineTask?.(id) === true),
    ...(modules.some(module => module.beforeFunction) ? { beforeFunction: async (call: FunctionCall) => { for (const module of modules) await module.beforeFunction?.(call); } } : {}),
    ...(modules.some(module => module.afterFunction) ? { afterFunction: async (call: FunctionCall, result: unknown) => { for (const module of modules) await module.afterFunction?.(call, result); } } : {}),
    ...(modules.some(module => module.beforeModelRequest) ? { beforeModelRequest: async (id: number) => { for (const module of modules) await module.beforeModelRequest?.(id); } } : {}),
    ...(modules.some(module => module.transientImages) ? { transientImages: (id: number) => modules.flatMap(module => module.transientImages?.(id) ?? []) } : {}),
    ...(modules.some(module => module.hiddenFunctions) ? { hiddenFunctions: (id?: number) => modules.flatMap(module => module.hiddenFunctions?.(id) ?? []) } : {}),
    noCards: id => modules.some(module => module.noCards?.(id) === true),
    ...modules.some(module => module.atScreen) ? { atScreen: (id: number) => modules.map(module => module.atScreen?.(id)).find(app => app !== undefined) } : {},
    ...modules.some(module => module.besideWork) ? { besideWork: (id: number) => modules.map(module => module.besideWork?.(id)).find(Boolean) } : {},
    skills: async () => (await Promise.all(modules.map(module => module.skills?.() ?? Promise.resolve([])))).flat(),
    disabledSkills: () => new Set(modules.flatMap(module => [...module.disabledSkills?.() ?? []])),
    reviewSkill: modules.find(module => module.reviewSkill)?.reviewSkill,
    skillUsed: name => { for (const module of modules) module.skillUsed?.(name); },
  };
  return {
    functions,
    routes,
    changes: modules.find(module => module.changes)?.changes,
    captures: modules.find(module => module.captures)?.captures,
    chatApprovals: modules.find(module => module.chatApprovals)?.chatApprovals,
    finishDiscoveryTurn: async (id: number, submission: string, answer: string) => { for (const module of modules) await module.finishDiscoveryTurn?.(id, submission, answer); },
    requestSettled: async (id: number, outcome: string, requestID: string | undefined, request: string | undefined) => {
      for (const module of modules) await module.requestSettled?.(id, outcome, requestID, request);
    },
    todosChanged: async () => { for (const module of modules) await module.todosChanged?.(); },
    disabledSkills: () => new Set(modules.flatMap(module => [...module.disabledSkills?.() ?? []])),
    setSkillEnabled: async (name: string, enabled: boolean) => { for (const module of modules) await module.setSkillEnabled?.(name, enabled); },
    forgetSkill: async (name: string) => { for (const module of modules) await module.forgetSkill?.(name); },
    invokeSkill: async (name: string, conversationId: number) => {
      context.profile().useSkill(name, conversationId);
      let skill: { name: string; instructions: string; services: string[] } | undefined;
      for (const module of modules) if (!skill) skill = await module.invokeSkill?.(name);
      if (!skill) return undefined;
      for (const module of modules) await module.attachServices?.(conversationId, skill.services);
      return skill;
    },
    start: async () => { for (const module of modules) await module.start?.(); },
    contentBusy: () => modules.some(module => module.content?.busy?.()),
    spaceTask: (call: FunctionCall) => modules.map(module => module.spaceTask?.(call)).find(Boolean),
    goalTask: (id: number) => modules.map(module => module.goalTask?.(id)).find(Boolean),
    quietRun: (id: number) => modules.some(module => module.quietRun?.(id) === true),
    spaceConnectionProof: async (domain: string) => {
      const owner = modules.find(module => module.spaceConnectionProof);
      if (!owner?.spaceConnectionProof) throw new HTTPError(503, "The original connector owner is unavailable.");
      return owner.spaceConnectionProof(domain);
    },
    permissionSchedules: async () => (await Promise.all(modules.map(module => module.permissionSchedules?.() ?? []))).flat(),
    conversationWatches: async (id: number) => (await Promise.all(modules.map(module => module.conversationWatches?.(id) ?? []))).flat(),
    discoveryReports: async () => (await Promise.all(modules.map(module => module.discoveryReports?.() ?? []))).flat(),
    quietConnectorProofs: async () => await modules.find(module => module.quietConnectorProofs)?.quietConnectorProofs?.() ?? new Map<string,string>(),
    pollQuietConnectors: async (signal: AbortSignal) => { for (const module of modules) await module.pollQuietConnectors?.(signal); },
    savedLogin: async (site: string) => {
      for (const module of modules) { const found = await module.savedLogin?.(site); if (found) return found; }
      return undefined;
    },
    saveLogin: async (url: string, username: string, password: string) => { await modules.find(module => module.saveLogin)?.saveLogin?.(url, username, password); },
    familiarWebVisit: async (url: string) => {
      for (const module of modules) if (await module.familiarWebVisit?.(url)) return true;
      return false;
    },
    serviceDependencies: async (domain: string) => {
      const values = await Promise.all(modules.map(module => module.serviceDependencies?.(domain) ?? { schedules: 0, activeSchedules: 0 }));
      return { schedules: values.reduce((sum, value) => sum + value.schedules, 0), activeSchedules: values.reduce((sum, value) => sum + value.activeSchedules, 0) };
    },
    contentSnapshot: async () => {
      const snapshots = await Promise.all(modules.map(module => module.content?.snapshot?.() ?? { data: {}, files: [] }));
      return { data: Object.assign({}, ...snapshots.map(snapshot => snapshot.data)) as Record<string, unknown>, files: snapshots.flatMap(snapshot => snapshot.files) };
    },
    resetContent: async (expected: Record<string, string | null>) => { for (const module of modules) await module.content?.reset?.(expected); },
    pauseContent: async () => {
      if (modules.some(module => module.content?.busy?.())) throw new HTTPError(409, "A workspace worker is active. Wait or explicitly stop it before continuing.");
      for (const module of [...modules].reverse()) await module.close?.();
    },
    close: async () => {
      for (const module of [...modules].reverse()) await module.close?.().catch(error => context.logs.warning("vm", error instanceof Error ? error.message : String(error)));
    },
  };
}

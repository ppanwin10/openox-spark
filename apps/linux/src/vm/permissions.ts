import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { codingWorkEnabled, computerTrustEnabled, connectedReadsEnabled, museParityEnabled, nativePermissionEditsEnabled, publicLookupEnabled, recallEnabled, reviewCardEnabled, startWithoutCardEnabled } from "../config";
import { computerPermissions } from "./computer-use";
import { HTTPError, json, payload } from "../http";
import type { VMRoute } from "./context";
import { actionLabel, defaultPolicy, policies, type PermissionChange, type Policy } from "./approvals";
import { exposedActions, qualifiedName } from "./services/catalog";
import type { Services } from "./services/manager";
import { isObject } from "./services/support";
import { directProtocols, protocolEnabled } from "./network-policy";
import { appName } from "./app-names";
import { programName } from "./terminal-programs";

const strictness: Record<Policy, number> = { allow: 0, ask: 1, block: 2 };
const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const browser = [
  { id: "ox.web.browser.publicPages", label: "Visit and read public pages", group: "read", available: true },
  { id: "ox.web.browser.visit", label: "Visit websites", group: "read", available: true },
  { id: "ox.web.browser.read", label: "Read page content", group: "read", available: true },
  { id: "ox.web.browser.interact", label: "Interact with pages", group: "write", available: true },
  { id: "ox.web.browser.credentials", label: "Fill saved credentials", group: "write", available: false,
    reason: "Safe origin-bound Host credential injection is unavailable. Saved passwords do not authorize Browser actions." },
  { id: "ox.web.browser.download", label: "Download files", group: "write", available: true },
  { id: "ox.web.browser.upload", label: "Upload files", group: "write", available: true },
  { id: "ox.web.browser.background", label: "Scheduled Browser access", group: "background", available: true },
] as const;
type Action = { id: string; label: string; group: string; available: boolean; reason?: string; policy: Policy | null; effective: Policy; scope: string };
type ObjectRow = { id: string; name: string; actions: Action[]; available: boolean; custom: boolean; reason?: string };

export function musePermissionRoute(services: Services): VMRoute {
  const { approvals, context } = services;
  const agentName = () => context.profile().identity.get().then(identity => identity.name || "OpenOx", () => "OpenOx");
  const inventory = async () => {
    const stored = await approvals.current();
    let actionCount = 0, bytes = 0;
    const budget = (value: unknown) => {
      bytes += Buffer.byteLength(JSON.stringify(value));
      if (bytes > 4 * 1024 * 1024) throw new HTTPError(503, "The complete permission inventory exceeds its response limit.");
    };
    const action = (id: string, label: string, group: string, fallback: Policy, available = true, reason?: string): Action => {
      if (++actionCount > 5000) throw new HTTPError(503, "The complete permission inventory exceeds its action limit.");
      const row = { id, label, group, available, ...(reason ? { reason } : {}), policy: stored.actions[id] ?? null,
        effective: approvals.policy(id, fallback), scope: approvals.resolution(id, fallback).scope };
      budget(row); return row;
    };
    const connectorRows: ObjectRow[] = [{ id: "@browser", name: "Browser", available: true,
      custom: browser.some(row => stored.actions[row.id] !== undefined),
      reason: "Arbitrary scripts require read, interact, upload and download permission together. Upload/download cannot be isolated inside a script. Persistent injected scripts and unsupervised sync are unavailable; background means actual scheduled Browser access.",
      actions: browser.map(row => {
        const projected = action(row.id, row.label, row.group, "ask", row.available, "reason" in row ? row.reason : undefined);
        if (row.id !== "ox.web.browser.publicPages" && row.id !== "ox.web.browser.visit") return projected;
        const resolved = approvals.browserResolution(null, row.id === "ox.web.browser.visit" ? "visit" : "publicPages");
        return { ...projected, effective: resolved.policy, scope: resolved.restricted ? "restriction" : resolved.scope };
      }) }];
    const state = await services.catalog.load();
    if (state.selected.size > 1000 || state.repositories.some(row => row.state === "failed")) throw new HTTPError(503, "The original connector inventory is incomplete or exceeds its limit.");
    for (const candidate of state.selected.values()) {
      if (candidate.kind === "ios") continue;
      const cached = await services.definitionFor(candidate.runtime).catch(() => undefined);
      const definition = cached?.kind === candidate.kind && cached.candidate.repository.id === candidate.repository.id ? cached
        : await services.catalog.definition(candidate).catch(() => undefined);
      if (!definition) {
        budget({ id: candidate.runtime, name: candidate.runtime });
        connectorRows.push({ id: candidate.runtime, name: candidate.runtime, actions: [], available: false, custom: false, reason: "The original connector definition is unavailable." });
        continue;
      }
      const actions = exposedActions(definition).map(row => action(qualifiedName(definition, row.id), row.label,
        (definition.kind === "api" || connectedReadsEnabled()) && !row.requireApproval ? "read" : "write", approvals.connectorFallback(definition.kind, row.requireApproval)));
      actions.push(action(`ox.connector.background:${definition.domain}`, "Scheduled connector access", "background", "ask"));
      connectorRows.push({ id: definition.domain, name: services.title(definition), available: true,
        custom: stored.sources[definition.domain] !== undefined || actions.some(row => row.policy !== null), actions,
        ...(definition.kind === "api" || connectedReadsEnabled() ? {} : { reason: "Website installers and unknown MCP tools are conservatively treated as write actions. Connection does not grant action permission." }) });
      budget({ id: definition.domain, name: services.title(definition) });
    }
    const sites = new Set(Object.keys(stored.actions).filter(key => key.startsWith("ox.web.browser:")).map(key => key.slice("ox.web.browser:".length).split(":")[0]!)
      .filter(site => /^[a-z0-9.-]{1,253}$/.test(site)));
    const websites: ObjectRow[] = [...sites].sort().map(site => ({ id: site, name: site, available: true, custom: true,
      actions: [action(`ox.web.browser:${site}`, "Website access", "read", "ask"),
        ...browser.filter(row => row.available).map(row => {
          const resolved = approvals.browserResolution(site, row.id.split(".").at(-1)! as BrowserCapability);
          const projected = action(`ox.web.browser:${site}:${row.id.split(".").at(-1)}`, row.label, row.group, resolved.policy);
          return { ...projected, effective: resolved.policy, scope: resolved.restricted ? "restriction" : resolved.scope };
        })] }));
    await context.profile().syncLibrary();
    const spaces: ObjectRow[] = (await context.profile().library.listSpaces()).map(space => ({ id: space.id, name: space.name, available: !space.missing,
      custom: stored.actions[`ox.space.bridge:${space.id}`] !== undefined,
      actions: [action(`ox.space.bridge:${space.id}`, "Call connected services", "write", "ask", !space.missing),
        action(`ox.space.privateData:${space.id}`, "Read private workspace data", "read", "block", false,
          "Private owner reads are not exposed to HTML. The original eight-function service bridge and sandbox remain unchanged.")] }));
    const scheduledTasks: ObjectRow[] = (await context.permissionSchedules()).map(task => ({ id: task.id, name: task.name, available: true,
      custom: stored.actions[`ox.schedule.execute:${task.id}`] !== undefined,
      actions: [action(`ox.schedule.execute:${task.id}`, "Start scheduled task", "background", "ask")] }));
    const protocols = directProtocols.map(item => ({ ...item, available: true, enabled: protocolEnabled(stored.actions, item.id),
      reason: item.id === "dns" ? "Structured queries use an explicit public resolver. Internal HTTP resolution is separate; stricter action policies still apply."
        : "One finite classified transport exchange requires per-connection approval. Not a complete application client or deep-packet inspection." }));
    // Decision 0093: the agent's steps on this computer (each critical kind is a permission), then the apps it used here or that have a rule.
    let computer: ObjectRow[] | undefined, about: { agent: string } | undefined;
    if (computerTrustEnabled()) {
      const machine = context.computer?.() ?? null, policy = machine?.appPolicy, rules = policy?.rules ?? {};
      const names = new Map((machine?.recentApps() ?? []).map(app => [app.bundleID, app.name]));
      const chosen = Object.keys(stored.actions).flatMap(key => /^ox\.computer\.(?:app|send):/.test(key) ? [key.slice(key.indexOf(":") + 1).split("#")[0]!] : []);
      const bundles = [...new Set([...names.keys(), ...Object.keys(rules), ...chosen])].filter(bundle => /^[A-Za-z0-9._-]{1,200}$/.test(bundle));
      await Promise.all(bundles.filter(bundle => !names.has(bundle)).map(async bundle => { const name = await appName(bundle); if (name) names.set(bundle, name); }));
      const apps = bundles.map(bundle => {
        const name = names.get(bundle) ?? bundle, rule = rules[bundle];
        // As computer use enforces it: the Mac's own rule (set only at the Mac), which a choice here may only make stricter, so an app the Mac limits is
        // shown, not changed, here. The Advanced default is for steps, not apps.
        const mac: Policy = rule === "ask" || rule === "block" ? rule : rule === "allow" || policy?.mode !== "allowlist" ? "allow" : "block";
        const id = `ox.computer.app:${bundle}`, picked = stored.actions[id], applies = !!picked && strictness[picked] >= strictness[mac];
        // Decision 0297: what a card's "Always approve" for messages in this app wrote, to be seen and taken back; without one there is nothing to change.
        const send = `ox.computer.send:${bundle}`, inside = Object.keys(stored.actions).filter(key => key.startsWith(`${send}#`)).sort();
        return { id: bundle, name, available: true, custom: picked !== undefined || stored.actions[send] !== undefined || inside.length > 0,
          actions: [{ ...action(id, `Use ${name}`, "write", mac, mac === "allow", mac === "allow" ? undefined : "Set on the computer itself."),
            effective: applies ? picked! : mac, scope: applies ? "action" : "fallback" },
          ...stored.actions[send] === undefined ? [] : [action(send, `Send messages in ${name}`, "write", "ask")],
          // Decision 0303: the same for a program in it, which takes the messages there.
          ...inside.map(key => action(key, `Send messages to ${programName(key.slice(send.length + 1))} in ${name}`, "write", "ask"))] };
      }).sort((one, other) => one.name.localeCompare(other.name));
      computer = [{ id: "@computer", name: "Steps on the computer", available: true, custom: computerPermissions.some(row => stored.actions[row.id] !== undefined),
        actions: computerPermissions.map(row => action(row.id, row.label, "write", row.fallback)) }, ...apps];
      about = { agent: await agentName() };
    }
    // Decision 0104: with recall on, the one action that lets the agent search past chats has its row here, as the older Settings answer has it.
    const conversations: ObjectRow[] | undefined = recallEnabled() ? [{ id: "@conversations", name: "Past chats", available: true,
      custom: stored.actions["ox.conversation.search"] !== undefined,
      actions: [action("ox.conversation.search", actionLabel("ox.conversation.search")!, "read", defaultPolicy("ox.conversation.search"))] }] : undefined;
    // Decision 0112: with coding work on, the two actions of the shared folders have their group here too, so that a card's "Always approve" can be seen and undone and a default that is Allow has a place to be changed.
    // Decision 0113: with the review card on, "Review finished work" is the third: Ask shows the card's buttons, Allow a quiet line, Block no card.
    const reviewing = reviewCardEnabled();
    const coding: ObjectRow[] | undefined = codingWorkEnabled() ? [{ id: "@coding", name: "Coding", available: true,
      custom: ["ox.code.run", "ox.code.start", ...reviewing ? ["ox.code.review"] : []].some(id => stored.actions[id] !== undefined),
      actions: [action("ox.code.run", actionLabel("ox.code.run")!, "write", "ask"), action("ox.code.start", actionLabel("ox.code.start")!, "write", startWithoutCardEnabled() ? "allow" : "ask"),
        ...reviewing ? [action("ox.code.review", actionLabel("ox.code.review")!, "write", "ask")] : []] }] : undefined;
    if ((conversations || coding) && !about) about = { agent: await agentName() };
    const objects = { connectors: connectorRows, websites, spaces, scheduledTasks, protocols, ...computer ? { computer } : {}, ...coding ? { coding } : {}, ...conversations ? { conversations } : {} };
    for (const row of [...spaces, ...scheduledTasks, ...computer ?? []]) budget({ id: row.id, name: row.name });
    const result = { available: true, revision: stored.revision, defaults: stored.defaults, ...about ? { computerAbout: about } : {},
      ...(publicLookupEnabled() ? { publicLookup: true } : {}),
      advancedOverrides: stored.defaultPolicy !== null || Object.keys(stored.sources).length > 0,
      groups: Object.entries(objects).map(([id, rows]) => ({ id, count: rows.length })), objects };
    if ((await approvals.current()).revision !== stored.revision) throw new HTTPError(409, "Permissions changed while loading. Reload before continuing.");
    if (Buffer.byteLength(JSON.stringify(result)) > 4 * 1024 * 1024) throw new HTTPError(503, "The complete permission inventory exceeds its response limit.");
    return result;
  };
  const editableActions = ({ objects }: Awaited<ReturnType<typeof inventory>>) => [
    objects.connectors.find(row => row.id === "@browser"), objects.computer?.find(row => row.id === "@computer"),
    objects.coding?.find(row => row.id === "@coding"), objects.conversations?.find(row => row.id === "@conversations"),
  ].flatMap(row => row?.available ? row.actions.filter(action => action.available && action.scope !== "restriction").map(action => action.id) : []);
  return async (request, url, parts, owner) => {
    if (!museParityEnabled()) throw new HTTPError(404, "Muse permissions are not enabled.");
    if (!owner || !await context.ownerActive?.(owner)) throw new HTTPError(403, "The original paired owner is unavailable.");
    if (parts.length === 2 && parts[0] === "requests" && uuid(parts[1]) && request.method === "GET") return json(await approvals.requestProof(owner, parts[1]));
    if (parts.length) throw new HTTPError(404, "Permission request not found.");
    const canEdit = () => nativePermissionEditsEnabled() && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request);
    if (request.method === "GET") {
      const data = await inventory();
      if (url.searchParams.get("native") !== "1" || !canEdit()) return json(data);
      return json({ ...data, nativeEdit: { device: owner, connection: context.settings().profile.id,
        epoch: context.contentEpoch?.() ?? 0, actions: editableActions(data) } });
    }
    if (request.method !== "POST") throw new HTTPError(405, "Use a permission request.");
    const body = await payload<Record<string, unknown>>(request, 8192);
    if (!isObject(body) || !uuid(body.requestId) || !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0) throw new HTTPError(400, "Send the permission request identity and current revision.");
    const { requestId, expectedRevision, nativeEdit, ...fields } = body;
    const checkScope = () => {
      if (!canEdit()) throw new HTTPError(403, "Use a direct paired workspace to change these permissions.");
      if (!isObject(nativeEdit) || Object.keys(nativeEdit).sort().join(",") !== "connection,device,epoch" ||
          nativeEdit.device !== owner || nativeEdit.connection !== context.settings().profile.id ||
          nativeEdit.epoch !== (context.contentEpoch?.() ?? 0) || request.signal.aborted)
        throw new HTTPError(409, "Reopen the original workspace before changing permissions.");
    };
    if (nativeEdit !== undefined) {
      checkScope();
      if (fields.confirm !== true || fields.operation !== "default" && fields.operation !== "action")
        throw new HTTPError(400, "Confirm the reviewed permission change.");
      delete fields.confirm;
    }
    const keys = Object.keys(fields).sort().join(",");
    const data = await inventory();
    const computerRows = (data.objects as { computer?: ObjectRow[] }).computer ?? [];
    const conversationRows = (data.objects as { conversations?: ObjectRow[] }).conversations ?? [];
    const codingRows = (data.objects as { coding?: ObjectRow[] }).coding ?? [];
    const rows = [...data.objects.connectors, ...data.objects.websites, ...data.objects.spaces, ...data.objects.scheduledTasks, ...computerRows, ...codingRows, ...conversationRows];
    let change: PermissionChange;
    if (fields.operation === "default" && keys === "operation,target,value" && (fields.target === "connectors" || fields.target === "web")
        && (fields.value === "some" || fields.value === "ask")) {
      change = { operation: fields.operation, target: fields.target, value: fields.value };
    } else if (fields.operation === "protocol" && keys === "confirm,enabled,id,operation" && fields.confirm === true
      && typeof fields.enabled === "boolean" && directProtocols.some(item => item.id === fields.id)) {
      change = fields as PermissionChange;
    } else if (fields.operation === "action" && keys === "id,operation,policy" && typeof fields.id === "string"
      && (fields.policy === null || policies.includes(fields.policy as Policy)) && rows.some(row => row.actions.some(action => action.id === fields.id && action.available))) {
      change = fields as PermissionChange;
    } else if (fields.operation === "source" && keys === "id,operation,policy" && typeof fields.id === "string"
      && (fields.policy === null || policies.includes(fields.policy as Policy)) && data.objects.connectors.some(row => row.id !== "@browser" && row.id === fields.id && row.available)) {
      change = fields as PermissionChange;
    } else if (fields.operation === "reset" && keys === "confirm,object,operation" && fields.confirm === true && typeof fields.object === "string"
      && ["all", "browser", ...data.objects.connectors.filter(row => row.id !== "@browser").map(row => `connector:${row.id}`),
        ...data.objects.websites.map(row => `website:${row.id}`), ...data.objects.spaces.map(row => `space:${row.id}`), ...data.objects.scheduledTasks.map(row => `schedule:${row.id}`),
        ...computerRows.map(row => `computer:${row.id}`), ...codingRows.map(row => `coding:${row.id}`), ...conversationRows.map(row => `conversations:${row.id}`)].includes(fields.object)) {
      change = fields as PermissionChange;
    } else throw new HTTPError(400, "Choose an available permission, default or explicitly confirmed reset.");
    if (nativeEdit !== undefined && change.operation === "action" && (!change.policy || !editableActions(data).includes(change.id)))
      throw new HTTPError(400, "Choose an available built-in permission.");
    const epoch = context.contentEpoch?.() ?? 0;
    const result = await approvals.change(owner, requestId, Number(expectedRevision), change, next => {
      if (change.operation !== "reset") return;
      if (change.object === "all") {
        delete next.defaultPolicy; next.sources = {}; next.actions = {};
        if (next.muse) next.muse.defaults = { connectors: "some", web: "some" };
        return;
      }
      const [kind, ...identity] = change.object.split(":"), id = identity.join(":");
      const remove = (key: string) => kind === "browser" ? key.startsWith("ox.web.browser.")
        : kind === "connector" ? approvals.belongs(key, id, `${stateKind(id)}:${id}`) || key === `ox.connector.background:${id}`
        : kind === "website" ? key === `ox.web.browser:${id}` || key.startsWith(`ox.web.browser:${id}:`)
        : kind === "computer" ? id === "@computer" ? computerPermissions.some(row => row.id === key) : key === `ox.computer.app:${id}` || key === `ox.computer.send:${id}` || key.startsWith(`ox.computer.send:${id}#`)
        : kind === "conversations" ? key === "ox.conversation.search"
        : kind === "coding" ? key === "ox.code.run" || key === "ox.code.start" || key === "ox.code.review"
        : key.startsWith(kind === "space" ? `ox.space.bridge:${id}` : `ox.schedule.execute:${id}`);
      const stateKind = (domain: string) => data.objects.connectors.find(row => row.id === domain)?.actions.find(row => /^(web|api|mcp):/.test(row.id))?.id.split(":")[0] ?? "web";
      next.actions = Object.fromEntries(Object.entries(next.actions).filter(([key]) => !remove(key)));
      if (kind === "connector") delete next.sources[id];
    }, async () => {
      if (context.contentEpoch?.() !== epoch || context.contentBlocked?.() || !await context.ownerActive?.(owner)) throw new HTTPError(409, "The workspace or paired owner changed. Nothing was saved.");
      if (nativeEdit !== undefined) checkScope();
    });
    return json(result);
  };
}
export type BrowserCapability = "visit" | "publicPages" | "read" | "interact" | "download" | "upload" | "background";

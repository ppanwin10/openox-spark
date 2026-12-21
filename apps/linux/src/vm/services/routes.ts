import { bodyBytes, HTTPError, json, payload } from "../../http";
import { encryptedTransport, requestChannels, sameOrigin } from "../../auth";
import type { VMRoute } from "../context";
import { exposedActions, qualifiedName, sessionsEnabled, type Definition } from "./catalog";
import type { Services } from "./manager";
import { builtInActions, policies, type Policy } from "./policy";
import { describe, isObject, sha256 } from "./support";
import { musePermissionRoute } from "../permissions";
import { nativeChatServicesEnabled, richAnswersEnabled } from "../../config";
import { clearBrowserCookies, clearWebsiteData, deleteLocalService, discardServicePackage, exportServicePackage, installServicePackage, openServicePage, readServicePackage, serviceDetail,
  servicePackageLimits, servicePreview, stageServicePackage, takeServicePackage } from "./detail";

export const namespaceOf = (definition: { kind: string; domain: string }) => definition.kind === "ios" ? definition.domain : `${definition.kind}:${definition.domain}`;

const directServices = (request: Request) => nativeChatServicesEnabled() && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request);
const staleService = () => new HTTPError(409, "The chat or service changed. Check the current attachments.");

export function serviceRoute(services: Services): VMRoute {
  const conversationOf = async (value: unknown) => {
    const id = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(id)) throw new HTTPError(400, "Choose a conversation");
    await services.context.profile().summary(id).catch(() => { throw new HTTPError(404, "Conversation not found"); });
    return id;
  };
  const refresh = (conversation: number) => services.context.profile().refreshTurnState(conversation)
    .catch(error => services.context.logs.warning("services", `turn state refresh failed: ${describe(error)}`));
  const scope = async (request: Request, owner: string | undefined, conversation: number | null) => {
    const context = services.context;
    if (!directServices(request) || !owner || !await context.ownerActive?.(owner)) throw new HTTPError(403, "Use a direct paired workspace.");
    if (conversation !== null) {
      const chat = await context.profile().summary(conversation);
      if (chat.archived || chat.temporary || chat.background) throw staleService();
    }
    if (request.signal.aborted || context.contentBlocked?.()) throw staleService();
    return { device: owner, connection: context.settings().profile.id, epoch: context.contentEpoch?.() ?? 0 };
  };
  const review = (definition: Definition, version: string, conversation: number | null, caller: Awaited<ReturnType<typeof scope>>) => {
    const record = conversation === null ? null : services.attachments.find(conversation, definition.domain);
    const identity = sha256(JSON.stringify([version, services.title(definition)]));
    return { identity, proof: sha256(JSON.stringify([caller, conversation, identity, record])) };
  };
  const checkedChange = async (request: Request, owner: string | undefined, domain: string, conversation: number) => {
    const input = await payload<unknown>(request, 2048);
    if (!isObject(input) || Object.keys(input).length !== 3 || !isObject(input.nativeEdit) || Object.keys(input.nativeEdit).length !== 3 ||
        typeof input.attached !== "boolean" || typeof input.expectedProof !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedProof)) {
      throw new HTTPError(400, "Review the service in this chat.");
    }
    const { nativeEdit, expectedProof, attached } = input;
    const verify = async (publishing?: string) => {
      const { candidate } = await services.selected(domain);
      if (candidate.kind === "ios") throw staleService();
      const definition = await services.catalog.definition(candidate), version = await services.catalog.version(candidate);
      const caller = await scope(request, owner, conversation);
      if (nativeEdit.device !== caller.device || nativeEdit.epoch !== caller.epoch || nativeEdit.connection !== caller.connection ||
          !!services.attachments.find(conversation, domain) === attached || publishing !== undefined && version !== publishing ||
          review(definition, version, conversation, caller).proof !== expectedProof) throw staleService();
    };
    await verify();
    return { attached, verify };
  };
  return async (request, url, parts, owner) => {
    const [domain, action] = parts;
    if (!domain && request.method === "GET") {
      const conversation = url.searchParams.has("conversation") ? await conversationOf(url.searchParams.get("conversation")) : null;
      const nativeServices = url.searchParams.get("native") === "1" && directServices(request) ? await scope(request, owner, conversation) : undefined;
      const attached = nativeServices && conversation !== null && url.searchParams.get("attached") === "1" ? services.attachments.list(conversation) : null;
      if (attached?.length === 0) return json({ nativeServices, conversation, services: [] });
      const state = await services.catalog.load();
      const candidates = attached ? attached.map(record => {
        const candidate = state.selected.get(record.domain);
        if (!candidate || candidate.repository.id !== record.repository || candidate.kind !== record.kind) throw staleService();
        return candidate;
      }) : [...state.selected.values()];
      const rows = await Promise.all(candidates.map(async candidate => {
        const base = { id: candidate.qualified, kind: candidate.kind, domain: candidate.runtime, repository: candidate.repository.id,
          alwaysApproved: services.approvals.explicit(candidate.runtime, namespaceOf({ kind: candidate.kind, domain: candidate.runtime }), "allow"),
          ...(conversation === null ? {} : { attached: !!services.attachments.find(conversation, candidate.runtime) }), saved: services.preferences.saved(candidate.runtime) };
        let definition: Definition;
        try { definition = await services.catalog.definition(candidate); }
        catch (error) {
          return { ...base, name: services.preferences.name(candidate.runtime) ?? candidate.runtime, description: "", faviconUrl: null, available: false,
            unavailableReason: describe(error), supportsLogin: false };
        }
        const ios = candidate.kind === "ios";
        const selection = nativeServices && !ios ? review(definition, await services.catalog.version(candidate), conversation, nativeServices) : {};
        return { ...base, ...selection, name: services.title(definition), description: definition.description, faviconUrl: definition.faviconUrl, available: !ios,
          ...(ios ? { unavailableReason: "Native iOS services need the Ox app on iPhone or Mac." } : {}), supportsLogin: sessionsEnabled(definition) };
      }));
      return json({ ...nativeServices ? { nativeServices, conversation } : {},
        services: rows.sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain)) });
    }
    if (domain && !action && request.method === "GET") return json(await serviceDetail(services, domain));
    if (domain && !action && request.method === "DELETE") {
      const deleted = await deleteLocalService(services, domain);
      services.context.logs.info("services", `local service deleted domain=${domain} kind=${deleted.kind} by=web`);
      return json({ ...deleted, deleted: true });
    }
    if (domain && action === "saved" && request.method === "PUT") {
      const saved = (await payload<{ saved?: unknown }>(request)).saved;
      if (typeof saved !== "boolean") throw new HTTPError(400, "Expected saved: true or false");
      await services.selected(domain).catch(() => { throw new HTTPError(404, "Service not found"); });
      await services.preferences.setSaved(domain, saved);
      services.changed();
      return json({ domain, saved });
    }
    if (domain && action === "website-data" && request.method === "DELETE") {
      const { expectedOrigin } = await payload<{ expectedOrigin?: unknown }>(request);
      await clearWebsiteData(services, domain, expectedOrigin);
      services.context.logs.info("services", `website data cleared domain=${domain}`);
      return json({ cleared: true });
    }
    if (domain && action === "page" && request.method === "POST") {
      const page = await openServicePage(services, domain);
      return json({ page: await services.context.browser.state(page.live) });
    }
    if (domain && action === "package" && request.method === "GET") {
      const archive = await exportServicePackage(services, domain);
      return new Response(archive, { headers: { "content-type": "application/vnd.ox.service+zip", "cache-control": "no-store",
        "content-disposition": `attachment; filename="${domain}.service"` } });
    }
    if (domain && action === "login" && request.method === "POST") {
      const snapshot = await services.snapshot(domain);
      if (snapshot.kind !== "web") throw new HTTPError(400, "This service has no website sign-in");
      const page = await services.web.openLogin(snapshot);
      services.context.logs.info("services", `login page opened domain=${domain}`);
      return json({ page: await services.context.browser.state(page.live) });
    }
    if (domain && action === "attach" && ["POST", "DELETE", "PUT"].includes(request.method)) {
      const checked = request.method === "PUT";
      if (checked && !directServices(request)) throw new HTTPError(403, "Use a direct paired workspace.");
      const conversation = await conversationOf(request.method === "POST"
        ? (await payload<{ conversation?: unknown }>(request)).conversation : url.searchParams.get("conversation"));
      if (checked && (parts.length !== 2 || url.search !== `?conversation=${conversation}`)) throw new HTTPError(400, "Choose one conversation.");
      const change = checked ? await checkedChange(request, owner, domain, conversation) : undefined;
      const attached = change?.attached ?? request.method === "POST";
      if (attached) {
        const { candidate } = await services.selected(domain).catch(() => { throw new HTTPError(404, "Service not found"); });
        if (candidate.kind === "ios") throw new HTTPError(400, "Native iOS services need the Ox app on iPhone or Mac.");
        const snapshot = await services.load(candidate);
        await services.attachments.put(conversation, { domain, kind: candidate.kind, repository: candidate.repository.id, version: snapshot.version },
          change && (() => change.verify(snapshot.version)));
        await services.preferences.setSaved(domain, true);
      } else {
        const record = services.attachments.find(conversation, domain);
        if (!record && checked) throw staleService();
        if (!record) return json({ domain, attached });
        await services.attachments.remove(conversation, domain, change?.verify);
        await services.conversations.closeWhere(item => item.owner === conversation && item.domain === domain);
        if (record.kind === "mcp" && !services.attachments.attachedAnywhere(domain)) await services.mcp.deactivate(domain);
      }
      await refresh(conversation);
      services.changed();
      services.context.logs.info("services", `${attached ? "attach" : "detach"} domain=${domain} conversation=${conversation} by=user`);
      return json({ domain, attached, ...checked ? { conversation } : {} });
    }
    if (domain && action === "approvals" && request.method === "DELETE") {
      const definition = await services.definitionFor(domain);
      await services.approvals.clear(domain, definition ? namespaceOf(definition) : `web:${domain}`);
      services.context.logs.info("services", `approvals cleared domain=${domain}`);
      services.changed();
      return json({ cleared: true });
    }
    throw new HTTPError(404, "Not found");
  };
}

export function serviceImportRoute(services: Services): VMRoute {
  return async (request, _url, parts) => {
    const [token] = parts;
    if (!token && request.method === "POST") {
      const value = readServicePackage(await bodyBytes(request, servicePackageLimits.archive, "This service package is too large."));
      const preview = await servicePreview(services, value);
      return json({ token: stageServicePackage(value), ...preview });
    }
    if (token && parts.length === 1 && request.method === "POST") {
      const replace = (await payload<{ replace?: unknown }>(request)).replace === true;
      const installed = await installServicePackage(services, takeServicePackage(token), replace);
      discardServicePackage(token);
      services.context.logs.info("services", `service imported domain=${installed.domain} kind=${installed.kind} replace=${replace}`);
      return json(installed, { status: 201 });
    }
    if (token && parts.length === 1 && request.method === "DELETE") { discardServicePackage(token); return json({ discarded: true }); }
    throw new HTTPError(404, "Not found");
  };
}

export function browserDataRoute(services: Services): VMRoute {
  return async (request, _url, parts) => {
    if (!richAnswersEnabled()) throw new HTTPError(404, "Not found");
    if (parts.length === 1 && parts[0] === "cookies" && request.method === "DELETE") { await clearBrowserCookies(services); return json({ cleared: true }); }
    throw new HTTPError(404, "Not found");
  };
}

export function permissionRoute(services: Services): VMRoute {
  const approvals = services.approvals;
  const muse = musePermissionRoute(services);
  return async (request, _url, parts, owner) => {
    if (parts[0] === "@muse") return muse(request, _url, parts.slice(1), owner);
    await approvals.load();
    if (services.connectors) await approvals.current();
    const [domain] = parts;
    if (!domain && request.method === "GET") {
      const stored = approvals.stored();
      const state = await services.catalog.load();
      const rows = await Promise.all([...state.selected.values()].filter(candidate => candidate.kind !== "ios").map(async candidate => {
        const name = await services.catalog.definition(candidate).then(definition => services.title(definition), () => services.preferences.name(candidate.runtime) ?? candidate.runtime);
        return { domain: candidate.runtime, name, policy: stored.sources[candidate.runtime] ?? null };
      }));
      return json({ default: stored.defaultPolicy, builtIn: { policy: stored.sources.ox ?? null, actions: builtInActions().map(action => ({ ...action, policy: stored.actions[action.id] ?? null })) },
        services: rows.sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain)) });
    }
    if (domain && parts.length === 1 && request.method === "GET") {
      const { candidate } = await services.selected(domain).catch(() => { throw new HTTPError(404, "Service not found"); });
      if (candidate.kind === "ios") throw new HTTPError(400, "Native iOS services need the Ox app on iPhone or Mac.");
      const definition = await services.catalog.definition(candidate);
      const stored = approvals.stored();
      const actions = [{ id: `ox.service.attach:${domain}`, label: "Attach to a conversation", default: "allow" as Policy },
        ...exposedActions(definition).map(action => ({ id: qualifiedName(definition, action.id), label: action.label,
          default: approvals.fallback(qualifiedName(definition, action.id), action.requireApproval ? "ask" : "allow") }))];
      return json({ domain, name: services.title(definition), policy: stored.sources[domain] ?? null, actions: actions.map(action => ({ ...action, policy: stored.actions[action.id] ?? null })) });
    }
    if (!domain && request.method === "PUT") {
      const body = await payload<{ scope?: unknown; id?: unknown; policy?: unknown }>(request);
      if (body.policy !== null && !policies.includes(body.policy as Policy)) throw new HTTPError(400, "Choose Ask, Always allow or Block");
      const policy = body.policy === null ? undefined : body.policy as Policy;
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (body.scope === "default") await approvals.setDefault(policy);
      else if (body.scope === "source" && id) await approvals.setSource(id, policy);
      else if (body.scope === "action" && id) await approvals.set(id, policy);
      else throw new HTTPError(400, "Choose what to change");
      services.context.logs.info("services", `permission scope=${String(body.scope)} id=${id || "-"} policy=${policy ?? "inherit"}`);
      if (!services.connectors) services.changed();
      return json({ saved: true });
    }
    throw new HTTPError(404, "Not found");
  };
}

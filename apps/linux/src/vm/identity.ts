import { identityInput, identityPatchSchema, soulPatchSchema, OxError, type FunctionCall } from "@openox/agent/linux";
import { Type } from "typebox";
import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { appShellEnabled, museParityEnabled, nativeAgentIdentityEnabled, nativeAppsEnabled, nativePortraitPreviewEnabled, phoneHostEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import type { VMFactory, VMRoute } from "./context";
import { FunctionApprovals } from "./skills-approval";

const statuses: Record<string, number> = { conflict: 409, not_found: 404, unavailable: 503, limit_exceeded: 409 };
const caller = Type.Object({ device: Type.String(), connection: Type.String(), epoch: Type.Integer() }, { additionalProperties: false });
const portrait = Type.Object({ id: Type.String({ minLength: 1, maxLength: 512 }), sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }) }, { additionalProperties: false });
export const identityModule: VMFactory = context => {
  const enabled = museParityEnabled(), approvals = FunctionApprovals.for(context.paths.state);
  const snapshot = async () => {
    await context.profile().syncLibrary();
    const [agent, soul] = await Promise.all([context.profile().identity.get(), context.profile().soulSnapshot()]);
    return { agent, soul };
  };
  const changed = () => context.emit({ type: "identity" });
  const route: VMRoute = async (request, url, parts, owner) => {
    if (!enabled) { if (!parts.length && request.method === "GET") return json({ available: false }); throw new HTTPError(503, "Agent identity is disabled on this Host."); }
    const direct = (displayOnly: boolean) => !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request)
      && (displayOnly ? nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled() : nativeAgentIdentityEnabled());
    const scope = async (displayOnly = false) => {
      if (!direct(displayOnly) || !owner || !await context.ownerActive?.(owner)) throw new HTTPError(403, "Use a direct paired workspace for this agent.");
      if (context.contentBlocked?.() || request.signal.aborted) throw new HTTPError(409, "Reopen the original workspace.");
      return { device: owner, connection: context.settings().profile.id, epoch: context.contentEpoch?.() ?? 0 };
    };
    try {
      if (!parts.length && request.method === "GET") {
        const displayOnly = url.searchParams.get("display") === "1" && !nativeAgentIdentityEnabled();
        const native = url.searchParams.get("native") === "1" && direct(displayOnly);
        const preview = nativePortraitPreviewEnabled() && direct(true);
        if (!native && !preview) return json({ available: true, documentAvailable: true, ...await snapshot() });
        await context.profile().syncLibrary();
        const [identity, soul] = await Promise.all([context.profile().identity.withPortrait(preview), context.profile().soulSnapshot()]);
        if (!native) return json({ available: true, documentAvailable: true, agent: identity.agent, portraitVersion: identity.portraitVersion, soul });
        const caller = await scope(displayOnly);
        return json({ available: true, documentAvailable: true, ...identity, soul, ...displayOnly ? { nativeDisplay: caller } : { nativeEdit: caller } });
      }
      if (parts.length === 1 && parts[0] === "portrait" && request.method === "GET" && nativePortraitPreviewEnabled()) {
        const version = url.searchParams.get("v") ?? "";
        if (url.searchParams.size !== 2 || url.searchParams.get("native") !== "1" || !/^[a-f0-9]{64}$/.test(version))
          throw new HTTPError(400, "Request the saved Agent portrait.");
        const profile = context.profile(), caller = await scope(true);
        if (request.headers.get("x-openox-content-epoch") !== String(caller.epoch)) throw new HTTPError(409, "Reopen the original workspace.");
        await profile.syncLibrary();
        const png = await profile.identity.portraitPreview(version);
        const [current] = await Promise.all([scope(true), profile.identity.verifyPortrait(version)]);
        if (!nativePortraitPreviewEnabled() || profile !== context.profile() || caller.epoch !== current.epoch || caller.connection !== current.connection)
          throw new HTTPError(409, "Reopen the original workspace.");
        return new Response(png, { headers: { "content-type": "image/png", "cache-control": "no-store",
          "x-openox-agent-portrait": version, "x-content-type-options": "nosniff" } });
      }
      if (parts.length === 1 && parts[0] === "document") {
        if (request.method === "GET") return json(await context.profile().identity.document());
        if (request.method === "PUT") {
          const input = identityInput(soulPatchSchema, await payload(request));
          // Decision 0105 (2b-3a): a full copy keeps the document, so saving it is numbered too.
          const saved = await context.profile().identity.saveDocument(input.text, input.expectedSourceRevision); changed(); return json(saved);
        }
      }
      if (!parts.length && request.method === "PATCH") {
        const body = await payload<Record<string, unknown>>(request);
        await context.profile().syncLibrary();
        if (body?.nativeEdit !== undefined) {
          const { nativeEdit, expectedPortrait, ...fields } = body;
          const current = await scope(), reviewed = identityInput(caller, nativeEdit);
          if (reviewed.device !== current.device || reviewed.connection !== current.connection || reviewed.epoch !== current.epoch)
            throw new HTTPError(409, "Reopen the original workspace before editing this agent.");
          if ((typeof fields.avatarPath === "string") !== (expectedPortrait !== undefined))
            throw new HTTPError(400, "Choose the original reviewed portrait.");
          const proof = expectedPortrait === undefined ? undefined : identityInput(portrait, expectedPortrait);
          const result = await context.profile().identity.update(fields, proof);
          changed();
          return json(result);
        }
        const result = await context.profile().identity.update(body); changed(); return json(result);
      }
      if (parts.length === 1 && parts[0] === "soul" && request.method === "PUT") {
        const input = identityInput(soulPatchSchema, await payload(request));
        const result = await context.profile().setSoul(input.text, input.expectedSourceRevision); changed(); return json(result);
      }
      throw new HTTPError(404, "Not found");
    } catch (error) { throw error instanceof OxError ? new HTTPError(statuses[error.code] ?? 400, error.message) : error; }
  };
  const authorize = async (call: FunctionCall, title: string) => {
    if (JSON.stringify(call.args, null, 2).length > 32_768) throw new OxError("invalid_argument", "Identity approval details exceed the full-detail budget.");
    await approvals.require(call, { action: call.name, title, args: call.args, detailLimit: 32_768,
      disclosure: "Agent identity and original SOUL guidance are shared with this model. They do not rename the Workspace, change MEMORY, grant permissions or override core rules." });
    call.signal.throwIfAborted();
  };
  const input = (call: FunctionCall) => { const { purpose: _purpose, ...fields } = call.args; return fields; };
  const write = async <T>(call: FunctionCall, title: string, work: () => Promise<T>) => {
    if ((await call.profile.summary(call.conversationId)).temporary) throw new OxError("permission_denied", "Temporary conversations cannot change persistent Agent identity.");
    await authorize(call, title); await call.profile.syncLibrary();
    const result = await work(); changed(); context.logs.info("identity", `${call.name} by=agent`); return result;
  };
  return { routes: { identity: route }, handlers: enabled ? {
    "ox.identity.get": async call => { await authorize(call, "Read Agent identity"); return snapshot(); },
    "ox.identity.update": async call => {
      const draft = identityInput(identityPatchSchema, input(call));
      return write(call, "Change Agent identity", () => call.profile.identity.update(draft));
    },
    "ox.identity.setSoul": async call => {
      const draft = identityInput(soulPatchSchema, input(call));
      return write(call, "Save Agent guidance", () => call.profile.setSoul(draft.text, draft.expectedSourceRevision));
    },
  } : undefined };
};

import type { FunctionCall, FunctionHandler } from "@openox/agent/linux";
import { chatSettingsEnabled, defaultRunLimitMinutes, folderAccessEnabled, modelConnectionsEnabled, personalInitiativeEnabled,
  proactiveMessagesEnabled, quietDiscoveryEnabled, runLimitChoices, runLimitsEnabled, searchEnginesEnabled, shoppingEnabled, voiceInputEnabled } from "../../config";
import type { Services } from "./manager";
import { connectorIdentity } from "./state";
import { fail } from "./support";

export function chatSettings(services: Services, chooseModel: FunctionHandler): Record<string, FunctionHandler> {
  const { context, approvals } = services;
  const { providers } = context;
  const current = (call: FunctionCall) => {
    if (!chatSettingsEnabled() || call.page || call.signal.aborted || !approvals.personalRequest(call.conversationId)
      || context.relayOrigin?.(call.conversationId)) throw fail("permission_denied", "Use a direct personal chat for Settings.");
  };
  const personal = (handler: FunctionHandler): FunctionHandler => async call => {
    current(call);
    const chat = await call.profile.summary(call.conversationId);
    if (chat.temporary || chat.background || chat.archived) throw fail("profile_required", "Use a regular chat for Settings.");
    return handler(call);
  };
  const optional: Record<string, () => boolean> = { websearch: searchEnginesEnabled, shopping: shoppingEnabled, voiceinput: voiceInputEnabled, folders: folderAccessEnabled };
  return {
    "ox.settings.change": personal(async call => {
      const { purpose, ...change } = call.args;
      const key = Object.keys(change)[0], value = key && change[key];
      const unsupported = () => fail("invalid_argument", "Choose exactly one supported preference and its value.");
      if (Object.keys(change).length !== 1) throw unsupported();
      const preference = () => {
        if (key === "automaticHelp" && personalInitiativeEnabled() && typeof value === "boolean") {
          return { update: { quietDiscovery: value }, read: () => quietDiscoveryEnabled(context.settings()), title: "Change automatic help" };
        }
        if (key === "finishedLine" && proactiveMessagesEnabled() && typeof value === "boolean") {
          return { update: { finishedLine: value }, read: () => context.settings().finishedLine === true, title: "Change finished task summaries" };
        }
        if (key === "runLimitMinutes" && runLimitsEnabled() && typeof value === "number" && runLimitChoices.some(limit => limit === value)) {
          return { update: { runLimitMinutes: value }, read: () => context.settings().runLimitMinutes ?? defaultRunLimitMinutes, title: "Change the run time limit" };
        }
        throw unsupported();
      };
      const { title, update, read } = preference(), before = read();
      if (before === value) return { key, value: before };
      await approvals.require(call, "ox.settings.change", "ask", { once: true, title, body: String(purpose),
        args: { setting: key, from: before, to: value } });
      const changed = () => fail("conflict", "The preference changed. Check Settings before retrying.");
      await context.updateSettings(update, async () => {
        await approvals.guard(call);
        current(call);
        if (preference().read() !== before) throw changed();
      });
      if (read() !== value) throw changed();
      if (key === "automaticHelp") context.emit({ type: "discovery" });
      return { key, value };
    }),
    "ox.settings.open": personal(async call => {
      const { section, domain, provider, connectionId } = call.args;
      if (typeof section !== "string" || optional[section]?.() === false || (domain !== undefined && section !== "services")
        || (provider !== undefined && section !== "models") || (connectionId !== undefined && !provider)) {
        throw fail("invalid_argument", "Choose an available Settings section and its matching target.");
      }
      if (typeof provider === "string") {
        await approvals.require(call, "ox.provider.list", "allow");
        const rows = providers.catalog().filter(row => row.id === provider && (!connectionId || row.connectionId === connectionId));
        if (rows.length !== 1) throw fail("invalid_argument", "Select one available model account.");
      }
      if (typeof domain === "string") {
        await approvals.require(call, "ox.service.inspect", "allow");
        if (!(await services.connectors?.detail(domain))?.available) throw fail("not_found", "Choose a connector available on this Host.");
      }
      current(call);
      await call.profile.postNotice(call.conversationId, { kind: "settings", section,
        ...(typeof domain === "string" ? { domain } : {}), ...(typeof provider === "string" ? { provider } : {}),
        ...(typeof connectionId === "string" ? { connectionId } : {}) }, { keepRead: true });
      return { state: "awaiting_user", section };
    }),
    ...modelConnectionsEnabled() ? {
      "ox.settings.models": personal(async call => {
        await approvals.require(call, "ox.provider.list", "allow");
        return { choices: providers.catalog().flatMap(row => row.connectionId && row.configured && (!call.args.provider || call.args.provider === row.id)
          ? [{ provider: row.id, connectionId: row.connectionId, models: row.models.map(model => model.id) }] : []) };
      }),
      "ox.settings.chooseModel": personal(chooseModel),
    } : {},
    "ox.settings.connector": personal(async call => {
      const { domain, enabled } = call.args;
      if (typeof domain !== "string" || typeof enabled !== "boolean") throw fail("invalid_argument", "Choose a connector and whether to enable it.");
      const before = await services.spaceConnectionProof(domain);
      const identity = connectorIdentity(before.kind, before.repository, domain);
      const original = services.preferences.connector(identity);
      if (original?.phase || original && original.definition !== before.definition) throw fail("conflict", "Reconnect this connector in Settings first.");
      if (enabled === !original?.disabled) return { domain, enabled, revision: before.revision };
      await approvals.require(call, "ox.service.update", "ask", { once: true, title: enabled ? "Resume connector" : "Pause connector",
        body: "This changes use across the Workspace. It does not disconnect the account or delete the connector.", args: { domain, enabled } });
      current(call);
      const latest = await services.spaceConnectionProof(domain);
      if (latest.proof !== before.proof || services.connectors?.busy()) throw fail("conflict", "The connector changed. Check it in Settings.");
      await services.preferences.update(file => {
        const existing = file.connectors?.[identity];
        if ((existing?.revision ?? 0) !== before.revision || before.revision === Number.MAX_SAFE_INTEGER) throw fail("conflict", "The connector changed.");
        if (!existing) services.preferences.connectorCapacity(identity);
        (file.connectors ??= {})[identity] = { kind: before.kind, repository: before.repository, definition: before.definition, domain,
          disabled: !enabled, revision: before.revision + 1, ...(existing?.sessionDigest ? { sessionDigest: existing.sessionDigest } : {}) };
      }, async () => { await approvals.guard(call); current(call); });
      services.changed();
      const saved = services.preferences.connector(identity);
      if (saved?.revision !== before.revision + 1 || saved.disabled === enabled) throw fail("conflict", "Check the connector in Settings.");
      return { domain, enabled, revision: saved.revision };
    }),
  };
}

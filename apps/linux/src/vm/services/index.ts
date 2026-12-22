import { browserJobsEnabled, chatFolderAccessEnabled, chatSettingsEnabled } from "../../config";
import { chatSettings } from "./chat-settings";
import { siteOf } from "../browser/site";
import type { VMFactory } from "../context";
import { appFiles } from "../app-files";
import { serviceFunctions } from "./functions";
import { Services } from "./manager";
import { Repositories, repositoryFunctions, repositoryRoute } from "./repositories";
import { browserDataRoute, permissionRoute, serviceImportRoute, serviceRoute } from "./routes";
import { searchFunction } from "./search";
import { passwordRoute, secretFunctions, secretRoute } from "./secrets";
import { quietConnectorUpdates } from "./quiet-updates";
import { personalInitiativeEnabled, quietDiscoveryAvailable } from "../../config";

export const servicesModule: VMFactory = async context => {
  const services = new Services(context);
  const repositories = new Repositories(context, services);
  const app = appFiles(context, services);
  await services.start();
  await repositories.cleanup();
  return {
    ...(quietDiscoveryAvailable() && !personalInitiativeEnabled() ? quietConnectorUpdates(services) : {}),
    handlers: {
      ...serviceFunctions(services),
      ...chatSettingsEnabled() ? chatSettings(services, app.chooseModel) : {},
      "ox.web.search": searchFunction(services),
      ...repositoryFunctions(services, repositories),
      ...secretFunctions(context, services.secrets, services.approvals),
    },
    limitations: ["Native iOS services such as Calendar, Contacts, Location, Messages, Notifications, and Reminders are unavailable on this Linux Host.",
      ...chatSettingsEnabled() ? ["For Settings use ox.settings tools. For adding or removing a local service use ox.service.create or ox.service.delete, never confuse pausing a connector with detaching or deleting it. "
        + (chatFolderAccessEnabled() ? "Use the in-chat folder request for reading a folder. Only offer Folders settings to manage saved shares. Offer the trusted page for credentials, other permissions or device settings."
          : "Offer the trusted page for credentials, permissions or device settings.") + " Never claim a handoff completed a change."] : [],
      browserJobsEnabled() ? "Website sign-in in Browser uses ox.web.browser.signIn: a login the user saved on this Host is filled by the Host after their approval and never shown to you; otherwise the user signs in on the live page. $secret references and frame-targeted service actions are not available; never claim an account is authenticated just because its secret metadata exists."
        : "Website sign-in uses a human handoff on this Host. Automatic saved-account sign-in through $secret references and frame-targeted service actions are not available; never claim an account is authenticated just because its secret metadata exists.",
      "Showing a prepared service page does not create native Done/Cancel controls or an automatic follow-up turn on this Host. Wait for the person's explicit message and inspect fresh state before continuing.",
      "On this Host, app/ has no settings.json because each browser keeps its own language, status.json reports no language or notifications, app/logs.jsonl holds at most the last 2,000 Host log entries since the Host started, with keys and tokens redacted, and app/providers.json changes only defaultModel: change provider definitions with ox.provider.save or ox.provider.delete."],
    serviceKinds: ["web", "api", "mcp"],
    appFiles: (call, request) => app.backend(call, request),
    attachedServices: conversation => services.attachedServices(conversation),
    familiarWebVisit: url => services.familiarWebVisit(url),
    savedLogin: site => services.secrets.loginFor(origin => siteOf(origin) === site),
    saveLogin: async (url, username, password) => { await services.secrets.saveLogin(url, username, password); },
    spaceConnectionProof: domain => services.spaceConnectionProof(domain),
    conversationRemoved: async conversation => {
      app.forget(conversation);
      const records = services.attachments.list(conversation);
      await services.attachments.removeConversation(conversation);
      await services.conversations.closeWhere(entry => entry.owner === conversation);
      services.mcp.removeConversation(conversation);
      for (const record of records) if (record.kind === "mcp" && !services.attachments.attachedAnywhere(record.domain)) await services.mcp.deactivate(record.domain);
    },
    conversationForked: async (source, fork) => { for (const record of services.attachments.list(source)) await services.attachments.put(fork, record); },
    attachServices: async (conversation, domains) => {
      let changed = false;
      for (const domain of domains) {
        if (services.attachments.find(conversation, domain)) continue;
        const selected = await services.selected(domain).catch(() => undefined);
        if (!selected || selected.candidate.kind === "ios") continue;
        const snapshot = await services.load(selected.candidate).catch(() => undefined);
        if (!snapshot) continue;
        await services.attachments.put(conversation, { domain, kind: selected.candidate.kind, repository: selected.candidate.repository.id, version: snapshot.version });
        context.logs.info("services", `attach domain=${domain} conversation=${conversation} by=skill`);
        changed = true;
      }
      if (!changed) return;
      await context.profile().refreshTurnState(conversation).catch(error => context.logs.warning("services", error instanceof Error ? error.message : String(error)));
      services.changed();
    },
    routes: { services: serviceRoute(services), repositories: repositoryRoute(services, repositories), secrets: secretRoute(context, services.secrets),
      passwords: passwordRoute(context, services.secrets), permissions: permissionRoute(services), "browser-data": browserDataRoute(services), "service-imports": serviceImportRoute(services),
      ...(services.connectors ? { connectors: services.connectors.route, "mcp-oauth": services.connectors.callback } : {}) },
    start: async () => { services.mcp.start(); },
    close: () => services.close(),
    content: { busy: () => services.connectors?.busy() ?? false, snapshot: async () => {
      const snapshot = await services.attachments.contentSnapshot();
      return { ...snapshot, data: { ...snapshot.data, keptCredentials: services.secrets.list().length } };
    }, reset: async expected => {
      await services.attachments.resetContent(expected["vm/state/attachments.json"]);
      await services.conversations.closeWhere(() => true);
    } },
  };
};

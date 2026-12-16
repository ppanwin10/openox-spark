import { t } from "./i18n";
import type { ModelChoice, Provider, Settings } from "./settings";

export const accountName = (provider: { id: string; name: string }) => provider.id === "openai" ? "ChatGPT" : provider.name;
export const connectionKey = (provider: Provider) => provider.connectionId ?? provider.id;
export const sameConnection = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.connectionId === b.connectionId;
export const matches = (provider: Provider, choice: ModelChoice | null) => !!choice && provider.id === choice.provider && provider.connectionId === choice.connectionId;
export const providerFor = (settings: Settings, choice: ModelChoice | null) => settings.modelConnections && !choice?.connectionId
  ? undefined : settings.providers.find(provider => matches(provider, choice));
export const selectable = (settings: Settings, provider: Provider) =>
  provider.configured && provider.models.length > 0 && (!settings.modelConnections || !!provider.connectionId);
export const offered = (settings: Settings, choice: ModelChoice | null) => {
  const provider = providerFor(settings, choice);
  return !!choice && !!provider?.configured && provider.models.some(model => model.id === choice.modelId);
};

export function selectionFor(provider: Provider, modelId: string, thinkingLevel?: string): ModelChoice {
  return { provider: provider.id, ...(provider.connectionId ? { connectionId: provider.connectionId } : {}), modelId, ...(thinkingLevel ? { thinkingLevel } : {}) };
}

export function recentChoices(current: ModelChoice | null, preferred: ModelChoice | null, previous: (ModelChoice | null)[]) {
  const found: ModelChoice[] = [];
  for (const choice of [current, preferred, ...previous]) {
    if (choice && !found.some(other => sameConnection(other, choice) && other.modelId === choice.modelId)) found.push(choice);
  }
  return found;
}

const baseName = (provider: Provider) => provider.account ? accountName(provider) : provider.name;
const detail = (provider: Provider) => provider.alias || provider.label || provider.adc?.project || (provider.custom ? provider.baseUrl : "");

export function connectionName(settings: Settings, provider: Provider, heading = false) {
  const base = baseName(provider);
  if (!settings.modelConnections || !provider.connectionId) return base;
  const label = detail(provider);
  const duplicate = settings.providers.some(other => other.connectionId && other.connectionId !== provider.connectionId
    && baseName(other) === base && detail(other) === label);
  return [base, !heading || provider.alias ? label : "", duplicate ? provider.connectionId.slice(-6) : ""].filter(Boolean).join(" · ");
}

export function unavailableName(choice: ModelChoice) {
  return [t("modelConnectionUnavailable"), choice.provider, choice.connectionId?.slice(-6)].filter(Boolean).join(" · ");
}

export function connectionIssue(provider: Provider) {
  if (provider.account === "signInAgain") return t("doorSignInAgain");
  switch (provider.status?.state) {
    case "keyRefused": return t("stateKeyRefused");
    case "serverDown": return t("stateServerDown");
    case "limit": return t("stateLimit");
    case "unreachable": return t("stateUnreachable", { name: baseName(provider) });
    default: return null;
  }
}

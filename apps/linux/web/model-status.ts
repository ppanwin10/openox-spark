import { api, relativeTime } from "./client";
import { h } from "./dom";
import { locale, t } from "./i18n";
import type { Settings } from "./settings";

/** Decision 0090 (slice C, gate on): a connection's plan, which one it is and one plain state, all from the last evidence. A state is always words, never colour alone. */
export type Status = { state: string; at: number };

/** The one state. An account is signed in, must sign in again, or has reached a limit; a key or a server shows what a reply, Check now or a probe last showed, and Not checked yet before any. */
export function stateText(options: { account?: "signedIn" | "signInAgain" | undefined; status?: Status | undefined; name: string }) {
  const { account, status, name } = options;
  if (account === "signInAgain") return t("doorSignInAgain");
  if (status?.state === "limit") return t("stateLimit");
  if (account) return t("doorSignedIn");
  if (!status) return t("stateNotChecked");
  switch (status.state) {
    case "working": return t("stateWorking", { time: relativeTime(status.at) });
    case "keyRefused": return t("stateKeyRefused");
    case "serverDown": return t("stateServerDown");
    default: return t("stateUnreachable", { name });
  }
}

const compact = (value: number) => new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
/** "41k tokens today", only where this computer counted some. */
export const todayText = (tokens: number | undefined) => tokens ? t("usageTodayShort", { tokens: compact(tokens) }) : null;

/** Tokens counted today for each connection, when counting is on (decision 0090, slice B). */
export async function tokensToday(settings: Settings) {
  const found = new Map<string, number>();
  if (!settings.modelUsage) return found;
  try {
    const usage = await api<{ connections: { id: string; models: { input: number; output: number; cacheRead: number; cacheWrite: number }[] }[] }>("/api/settings/usage?period=today");
    for (const entry of usage.connections) found.set(entry.id, entry.models.reduce((sum, model) => sum + model.input + model.output + model.cacheRead + model.cacheWrite, 0));
  } catch { /* the line is left out */ }
  return found;
}

/** The plan in this language: OpenRouter's Free and Paid are ours to translate; a provider's own tier name (Plus, Pro) is kept as it gave it. */
export const planText = (plan: string) => plan === "Free" ? t("planFree") : plan === "Paid" ? t("planPaid") : plan;

/** The name, with the plan beside it where the provider or the token reported one. */
export const nameWithPlan = (name: string, plan?: string) => h("span", { className: "name-line" }, h("strong", {}, name), plan ? h("span", { className: "tag subtle", "data-testid": "connection-plan" }, planText(plan)) : null);

/** Under the name: which one it is, then the state and, where this computer counted some, today's tokens. `detail` is the longer reason, kept for a tooltip. */
export function statusLines(label: string | undefined, state: string, today: string | null, detail?: string) {
  return h("span", { className: "status-lines" }, label ? h("span", { className: "status-line mono", "data-testid": "connection-label" }, label) : null,
    h("span", { className: "status-line", "data-testid": "connection-state", ...detail ? { title: detail } : {} }, [state, today].filter(Boolean).join(" · ")));
}

import { HostAwayError, isNetworkError } from "./connection";
import { hostText, locale, spacedLatin, t, type StringKey } from "./i18n";

/** Clear errors (owner request 2026-12-01): every failure reads as what happened in plain words, plus one way forward.
 * The original text is kept for "Technical details", never shown as the main message. */
export type Cause = "offline" | "restarting" | "modelMissing" | "keyRejected" | "rateLimited" | "modelOffline" | "nothingNew"
  | "modelPolicy" | "modelAccess" | "modelCredits" | "modelContext" | "modelBusy"
  | "speechMissing" | "changed" | "denied" | "notFound" | "input" | "needsComputer" | "readOnly" | "generic";
export type Fix = "retry" | "models" | "reload";
export interface Explained { cause: Cause; title: string; body: string; fix?: Fix; detail: string }

const network = /^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|The network connection was lost\.?|The Internet connection appears to be offline\.?)$/i;
// Wording that means nothing to a user; such Host text is never shown as the main message.
const internal = /source-bound|\bdraft\b|\boperation\b|finali[sz]ed|capabilit|receipt|evidence|\bRPC\b|loopback|schema|undefined|\bnull\b|\bstack\b|\bE[A-Z]{3,}\b|JSON|ox\.[a-z]+\.|\bHost\b|provider|\bSettings\b/;
const patterns: [RegExp, Cause][] = [
  [/no default model|no model is configured|add a model provider|configure an available default model/i, "modelMissing"],
  [/\b401\b|\b403\b|unauthori[sz]ed|invalid[ _-]?api[ _-]?key|incorrect api key|api key not valid|x-api-key|authentication/i, "keyRejected"],
  [/\b429\b|\b529\b|rate.?limit|quota|insufficient_quota|resource_exhausted|overloaded|too many requests/i, "rateLimited"],
  [/econnrefused|enotfound|etimedout|fetch failed|connection error|socket hang up|unable to connect|timed out/i, "modelOffline"],
  [/source-bound|source scope|public lookup was not verified|unsupported public draft/i, "nothingNew"],
  [/media service|speech service|voice service/i, "speechMissing"],
];
const codes: Record<string, Cause> = {
  model_policy: "modelPolicy", model_access: "modelAccess", model_credits: "modelCredits", model_context: "modelContext", model_busy: "modelBusy",
  model_missing: "modelMissing", model_unavailable: "modelMissing", provider_auth: "keyRejected", provider_limit: "rateLimited",
  model_server_offline: "modelOffline", speech_unavailable: "speechMissing", conflict: "changed", permission_denied: "denied", not_found: "notFound",
  needs_computer: "needsComputer", read_only: "readOnly",
};
const copy: Record<Cause, [StringKey, StringKey, Fix?]> = {
  offline: ["errOfflineTitle", "errOfflineBody", "retry"],
  restarting: ["errRestartingTitle", "errRestartingBody", "retry"],
  modelMissing: ["errModelMissingTitle", "errModelMissingBody", "models"],
  modelPolicy: ["errPolicyTitle", "errPolicyBody", "models"],
  modelAccess: ["errAccessTitle", "errAccessBody", "models"],
  modelCredits: ["errCreditsTitle", "errCreditsBody", "models"],
  modelContext: ["errContextTitle", "errContextBody"],
  modelBusy: ["errLimitTitle", "errBusyBody", "retry"],
  keyRejected: ["errKeyTitle", "errKeyBody", "models"],
  rateLimited: ["errLimitTitle", "errLimitBody", "retry"],
  modelOffline: ["errModelOfflineTitle", "errModelOfflineBody", "models"],
  nothingNew: ["errNothingNewTitle", "errNothingNewBody", "retry"],
  speechMissing: ["errSpeechTitle", "errSpeechBody", "retry"],
  changed: ["errChangedTitle", "errChangedBody", "reload"],
  denied: ["errDeniedTitle", "errDeniedBody"],
  notFound: ["errNotFoundTitle", "errNotFoundBody", "reload"],
  input: ["errGenericTitle", "errGenericBody"],
  needsComputer: ["errNeedsComputerTitle", "errNeedsComputerBody"],
  readOnly: ["errReadOnlyTitle", "errReadOnlyBody"],
  generic: ["errGenericTitle", "errGenericBody", "retry"],
};

/** Decision 0047, made explicit (owner, 12-03): with OPENOX_NATIVE_APPS (`data-reach-steps`), a lost connection names the fix for how this
 * device reaches the Host, judged from the page's own address. Other addresses keep the general line. */
export type Reach = "device" | "tailnet" | "home" | "local" | "other";
export function reachOf(hostname: string, online: boolean): Reach {
  if (!online) return "device";
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host)) return "local";
  if (host.endsWith(".ts.net")) return "tailnet";
  if (host.endsWith(".local")) return "home";
  const octets = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!octets) return "other";
  const a = Number(octets[1]), b = Number(octets[2]);
  if (a === 100 && b >= 64 && b <= 127) return "tailnet";
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) ? "home" : "other";
}
const reachLines: Record<Exclude<Reach, "other">, StringKey> = {
  device: "errOfflineDeviceBody", tailnet: "errOfflineTailnetBody", home: "errOfflineHomeBody", local: "errOfflineLocalBody",
};

const statusOf = (error: unknown) => typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : undefined;
const codeOf = (error: unknown) => typeof error === "object" && error && "code" in error && typeof error.code === "string" ? error.code : undefined;

export function causeOf(error: unknown): Cause {
  const message = error instanceof Error ? error.message : String(error ?? ""), status = statusOf(error), code = codeOf(error);
  if ((error instanceof TypeError && status === undefined) || network.test(message.trim())) return "offline";
  // Decision 0064 (C4): in the app shell, WebKit's "Fetch is aborted", timeouts and a change refused while the Host is away are lost connections too.
  if (error instanceof HostAwayError || document.documentElement.hasAttribute("data-app-shell") && status === undefined && isNetworkError(error)) return "offline";
  if (code && codes[code]) return codes[code];
  for (const [pattern, cause] of patterns) if (pattern.test(message)) return cause;
  if (status === 502 || status === 503 || status === 504) return "restarting";
  if (status === 409) return "changed";
  if (status === 403) return "denied";
  if (status === 400 || status === 413 || status === 422) return "input";
  return "generic";
}

/** A plain explanation of `error`. A specific, readable Host message (for example a form validation) is kept as the body.
 * Decision 0089: with `account` (an account-signed-in provider's name for the failing model), a refused sign-in reads as signing in to it again.
 * Decision 0090 (slice C2): with `connection` (a key or a server, by name), a refused key, a limit and an unreachable model name it, in the words its Models row uses. */
const namedTitles: Partial<Record<Cause, (local: boolean) => StringKey>> = {
  keyRejected: () => "errKeyNamedTitle", rateLimited: () => "errLimitNamedTitle", modelOffline: local => local ? "errServerNamedTitle" : "errReachNamedTitle",
};
export const needsModelChange = (issue: unknown) => issue === "model_policy" || issue === "model_access" ||
  issue === "model_credits" || issue === "model_context" || issue === "provider_auth" || issue === "model_missing";

export function explain(error: unknown, options: { account?: string; connection?: { name: string; local: boolean }; modelIssue?: string | null } = {}): Explained {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const issue = typeof options.modelIssue === "string" && Object.hasOwn(codes, options.modelIssue) ? codes[options.modelIssue] : undefined;
  const inferred = issue ?? causeOf(error);
  const cause = options.modelIssue === null && ["keyRejected", "rateLimited", "modelOffline"].includes(inferred) ? "generic" : inferred;
  // Decision 0064 (C4, C10): while the Host is away, the status at the top has the cause and the fix; this only says what it means here, with no raw text.
  const away = document.documentElement.dataset.hostAway;
  if (away && (cause === "offline" || cause === "restarting")) {
    const machine = t(away === "mac" ? "connMachineMac" : "connMachineComputer");
    return { cause: "offline", title: t("errHostAwayTitle"), body: spacedLatin(t("errHostAwayBody", { machine })), detail: "" };
  }
  if (options.account && (cause === "keyRejected" || !issue && /invalid_grant|invalid_token|sign in again|token (?:expired|revoked)/i.test(raw)))
    return { cause: "keyRejected", title: t("errSignInTitle", { name: options.account }), body: t("errSignInBody", { name: options.account }), fix: "models", detail: raw };
  const named = options.connection && namedTitles[cause];
  if (options.connection && named) return { cause, title: t(named(options.connection.local), { name: options.connection.name }), body: t(copy[cause][1]), fix: copy[cause][2], detail: raw };
  if (issue === "keyRejected") return { cause, title: t("errAuthTitle"), body: t("errAuthBody"), fix: "models", detail: raw };
  const [title, body, fix] = copy[cause], detail = hostText(raw);
  // Keep a Host sentence that already reads well in the user's language: it says more than a generic line.
  const readable = !!raw && raw.length <= 160 && !internal.test(raw) && (locale.startsWith("en") || detail !== raw);
  if ((cause === "input" || cause === "generic" || cause === "changed" || cause === "notFound") && readable)
    return { cause, title: t(title), body: detail, fix, detail: "" };
  const reach = cause === "offline" && document.documentElement.hasAttribute("data-reach-steps") ? reachOf(location.hostname, navigator.onLine) : "other";
  if (reach !== "other") return { cause, title: t(title), body: t(reachLines[reach]), fix, detail: raw };
  return { cause, title: t(title), body: t(body), fix, detail: raw === t(body) ? "" : raw };
}

export const fixLabel = (fix: Fix) => t(fix === "retry" ? "museRetry" : fix === "models" ? "errOpenModels" : "pageReload");
/** Runs a fix; `retry` needs the caller's own retry. */
export function runFix(fix: Fix, retry?: () => void) {
  if (fix === "retry") retry?.();
  else if (fix === "models") location.hash = "#/settings/models";
  else location.reload();
}

/** One readable line for inline page errors: title, then what to do. */
export const sentence = (explained: Explained) => `${explained.title}${locale.startsWith("zh") ? "。" : ". "}${explained.body}`;
/** Decision 0064 (C4): while the Host is away, a failure that's the connection's reads as the pages' own line ("Not available right now…"), never raw text;
 * otherwise undefined. */
export const awayLine = (error: unknown) => document.documentElement.dataset.hostAway && isNetworkError(error) ? sentence(explain(error)) : undefined;
/** Rich pages read errors through `explain`; otherwise the caller's original wording stays. */
export const richDescribe = (error: unknown, fallback: (error: unknown) => string) =>
  document.documentElement.hasAttribute("data-rich-pages") ? sentence(explain(error)) : fallback(error);

export const readFailure = (error: unknown, describe: (error: unknown) => string) =>
  document.documentElement.hasAttribute("data-ui-polish") && causeOf(error) === "generic" && explain(error).detail
    ? t("museReadFailed") : describe(error);

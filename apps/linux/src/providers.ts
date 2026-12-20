import { clampThinkingLevel, createModels, createProvider, getSupportedThinkingLevels, type AssistantMessage, type Credential, type CredentialInfo, type CredentialStore, type Context, type Message, type Model, type Models, type Api, type MutableModels, type Provider } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { dirname, join } from "node:path";
import { lstatSync } from "node:fs";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { OxError, type ModelChoice } from "@openox/agent/linux";
import { copilotSignInEnabled, modelChoiceEnabled, modelConnectionsEnabled, modelUsageEnabled, providerSignInEnabled, readJSON, richAnswersEnabled, writeJSON, type HostSettings, type LocalMachine } from "./config";
import { connectionConflict, connectionIndexKey, connectionRef, connectionSource, connectionUnavailable, ModelConnections, newConnection, slotOf, type ConnectionChange, type ModelConnection } from "./model-connections";
import { definitionProvider, hostSupport, validateDefinition, type ProviderDefinition } from "./vm/models-definitions";
import { hostTimeZone } from "./vm/schedules-recurrence";

export const customProviderID = "custom";
export const machinePrefix = "machine-";
export const isLocalProvider = (id: string) => id === customProviderID || id.startsWith(machinePrefix);
export const vertexProviderID = "google-vertex";
const adcSchema = Type.Object({
  project: Type.String({ pattern: "^[a-z][a-z0-9-]{4,61}[a-z0-9]$" }),
  location: Type.String({ pattern: "^(global|[a-z]{2,20}-[a-z0-9-]{1,30}[0-9])$" }),
}, { additionalProperties: false });
export interface VertexADCInfo {
  project: string | null; location: string | null;
  credentialState: "available" | "missing" | "insecure" | "unavailable" | "invalid";
}
function adcFileState(path: string): VertexADCInfo["credentialState"] {
  try {
    const directory = lstatSync(dirname(path)), file = lstatSync(path), uid = process.getuid?.();
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.mode & 0o077 || directory.uid !== uid
      || !file.isFile() || file.isSymbolicLink() || file.mode & 0o077 || file.uid !== uid || file.size < 1 || file.size > 65_536) return "insecure";
    return "available";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unavailable";
  }
}

export function localMachines(settings: Pick<HostSettings, "custom" | "machines">): LocalMachine[] {
  return [...(settings.custom ? [{ id: customProviderID, ...settings.custom }] : []), ...(settings.machines ?? [])];
}

export function withoutMachine(settings: HostSettings, id: string): Partial<HostSettings> {
  return { ...(id === customProviderID ? { custom: undefined } : { machines: (settings.machines ?? []).filter(machine => machine.id !== id) }),
    defaultModel: settings.defaultModel?.provider === id && !settings.defaultModel.connectionId && !modelConnectionsEnabled() ? undefined : settings.defaultModel };
}

const sampling = (id: string): Record<string, unknown> => /^qwen3\.[5-9]/i.test(id) ? { presence_penalty: 1.5 } : {};

function withSampling(provider: Provider): Provider {
  const prepare = <T extends { onPayload?: (payload: unknown, model: Model<Api>) => unknown }>(options?: T) => ({ ...options,
    onPayload: async (payload: unknown, model: Model<Api>) => ({ ...sampling(model.id), ...(await options?.onPayload?.(payload, model) ?? payload) as Record<string, unknown> }) }) as unknown as T;
  return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, headers: provider.headers, auth: provider.auth, getModels: () => provider.getModels(),
    stream: (model, context, options) => provider.stream(model, context, prepare(options)),
    streamSimple: (model, context, options) => provider.streamSimple(model, context, prepare(options)) };
}
function sentAt(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (time: number) => {
    const part = Object.fromEntries(format.formatToParts(time).map(({ type, value }) => [type, value]));
    return `[${part.weekday} ${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${timeZone}]`;
  };
}

const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const datePatterns: [RegExp, (m: RegExpExecArray) => [number, number, number]][] = [
  [/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi,
    m => [Number(m[3]), months[m[1]!.slice(0, 3).toLowerCase()]!, Number(m[2])]],
  [/\b(\d{4})-(\d{2})-(\d{2})\b/g, m => [Number(m[1]), Number(m[2]), Number(m[3])]],
  [/(\d{4})年(\d{1,2})月(\d{1,2})日/g, m => [Number(m[1]), Number(m[2]), Number(m[3])]],
];
export function dateDistances(text: string, time: number, timeZone: string) {
  const local = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time).map(p => [p.type, p.value]));
  const today = Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day));
  const found: { index: number; note: string }[] = [], labels = new Set<string>();
  for (const [pattern, parse] of datePatterns) for (const m of text.matchAll(pattern)) {
    const [year, month, day] = parse(m as RegExpExecArray), target = Date.UTC(year, month - 1, day), check = new Date(target);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || labels.has(m[0])) continue;
    const days = Math.round((target - today) / 86_400_000); labels.add(m[0]);
    found.push({ index: m.index ?? 0, note: `${m[0]} = ${days === 0 ? "today" : days > 0 ? `in ${days} days` : `${-days} days ago`}` });
  }
  return found.sort((a, b) => a.index - b.index).slice(0, 6).map(f => f.note);
}

function stamped(message: Message, prefix: (time: number) => string, timeZone = hostTimeZone()): Message {
  if (message.role !== "user" || !(message.timestamp > 0)) return message;
  const body = typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? part.text : "").join("\n");
  const notes = process.env.OPENOX_DATE_HINTS === "1" ? dateDistances(body, message.timestamp, timeZone) : [];
  const line = prefix(message.timestamp) + (notes.length ? `\n[Computed from today's date above; do not recompute: ${notes.join("; ")}]` : "");
  if (typeof message.content === "string") return { ...message, content: message.content ? `${line}\n\n${message.content}` : line };
  const [first, ...rest] = message.content;
  return { ...message, content: first?.type === "text" ? [{ ...first, text: first.text ? `${line}\n\n${first.text}` : line }, ...rest] : [{ type: "text", text: line }, ...message.content] };
}

const requests = new Set<PropertyKey>(["stream", "complete", "streamSimple", "completeSimple"]);

export function withSendTimes<T extends Models>(models: T, lookup?: Models["getModel"]): T {
  return new Proxy(models, { get(target, key) {
    if (key === "getModel" && lookup) return lookup;
    const value = Reflect.get(target, key, target);
    if (typeof value !== "function") return value;
    if (!requests.has(key)) return value.bind(target);
    return (model: Model<Api>, context: Context, ...rest: unknown[]) => {
      const prefix = sentAt(hostTimeZone());
      return value.call(target, model, { ...context, messages: context.messages.map(message => stamped(message, prefix)) }, ...rest);
    };
  } });
}

/** Decision 0090: every request the Host makes through its one Models object is counted when it returns its message, whoever asked (a chat, a background run, a provider function). */
export function withUsage<T extends Models>(models: T, count: (message: AssistantMessage) => void): T {
  const counted = (message: AssistantMessage) => { try { count(message); } catch {} return message; };
  return new Proxy(models, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (typeof value !== "function") return value;
    if (!requests.has(key) && key !== "streamDeferred" && key !== "fetchDeferred") return value.bind(target);
    return (...args: unknown[]) => {
      const result = value.apply(target, args);
      if (typeof result?.result === "function") { void Promise.resolve(result.result()).then(counted, () => {}); return result; }
      return typeof result?.then === "function" ? result.then(counted) : result;
    };
  } });
}

export const copilotProviderID = "github-copilot";
const excluded = new Set([copilotProviderID, "openai-codex", "radius", "typesafe"]);
const accountLogins = new Set(["openai", "openrouter"]);
/** Decisions 0087, 0089 and 0091: the providers a person can sign in to with an account (ChatGPT plan usage through OpenAI, OpenRouter, and GitHub Copilot with its own gate). */
export const accountLogin = (providerId: string) => accountLogins.has(providerId) || (providerId === copilotProviderID && copilotSignInEnabled());
/** Decision 0091: GitHub Copilot's token comes from an exchange at GitHub, so a pasted key cannot stand in for the sign-in. */
const accountOnly = (providerId: string) => providerId === copilotProviderID;
const authRejected = (error: unknown) => /\((?:400|401|403)\)|invalid_grant|invalid_token|reconnect|unauthori[sz]ed/i.test(error instanceof Error ? error.message : String(error));

/** Decision 0090 (slice C): what the evidence says about a connection. Only what a reply, Check now or a server's own answer showed; never a guess and never from a timer. */
export type ConnectionState = "working" | "keyRefused" | "unreachable" | "limit" | "serverDown";
export type ConnectionStatus = { state: ConnectionState; at: number; modelId?: string; thinkingLevel?: ModelChoice["thinkingLevel"] };
const rejectedKey = /\b401\b|unauthori[sz]ed|authentication|invalid[ _-]?(?:api[ _-]?)?key|incorrect api key|api key (?:is )?(?:invalid|not valid|missing)/i;
const rejectedSignIn = /\b401\b|unauthori[sz]ed|invalid[ _-]?(?:api[ _-]?key|token|grant)|authentication|sign in again|token (?:expired|revoked)/i;
const unreachable = /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|socket|unable to connect|connection (?:refused|reset|error)|getaddrinfo|timed? ?out/i;
/** What a failed reply's or request's own words say. */
export const failureState = (text: string): "keyRefused" | "limit" | "unreachable" | undefined =>
  /\b403\b/.test(text) || rejectedKey.test(text) ? "keyRefused"
    : /\b402\b|\b429\b|rate.?limit|quota|insufficient|credit balance|billing|too many requests/i.test(text) ? "limit"
      : unreachable.test(text) || /network/i.test(text) ? "unreachable" : undefined;
/** A sign-in or key the provider refused, including an account's token that could not be refreshed: one meaning for "Sign in again" (Models) and for the notice of a failed request. */
export const signInRefused = (text: string) => /\b403\b/.test(text) || rejectedSignIn.test(text);

const modelRecoveryEnabled = () => modelConnectionsEnabled() && richAnswersEnabled();
export function modelIssue(message: unknown) {
  if (!message || typeof message !== "string" || !modelRecoveryEnabled()) return;
  const text = message.slice(0, 8192);
  if (/source-bound|source scope|public lookup was not verified|unsupported public draft|^Stopped\.$/i.test(text)) return;
  if (/vertexai\.allowedModels\b|organi[sz]ation(?:al)? policy.{0,160}\b(?:disallowed|blocked|disabled) model\b/i.test(text) ||
    /\bmodel\b.{0,100}\b(?:blocked|not allowed|disabled) (?:by|for) (?:your |the )?(?:organi[sz]ation|administrator|policy)\b/i.test(text)) return "model_policy";
  if (/\b(?:model_not_found|deploymentnotfound|model_access_denied|unsupported_model)\b|aiplatform\.endpoints\.predict.{0,40}\bdenied\b/i.test(text) ||
    /(?:no access to|(?:not|n['’]t) have access to|not authori[sz]ed to use) (?:this |the |the requested )?model\b/i.test(text) ||
    /\bmodel\b.{0,100}\b(?:does not exist|not found|has been retired|has been deprecated|is not available for your account)\b/i.test(text)) return "model_access";
  if (/context_length_exceeded|maximum context length|context window (?:is )?(?:full|exceeded)|(?:prompt|input) (?:is )?too long|input token count.{0,80}exceeds/i.test(text)) return "model_context";
  if (/\b402\b|insufficient[_ ](?:quota|credits?|balance|funds)|credit balance|billing[_ ](?:disabled|not enabled|hard limit|hard_limit_reached)|payment required/i.test(text)) return "model_credits";
  if (/\b529\b|overloaded|model is busy|temporarily unavailable/i.test(text)) return "model_busy";
  if (/no default model|no model is configured|add a model provider|configure an available default model/i.test(text)) return "model_missing";
  if (/\b429\b|rate.?limit|quota|resource_exhausted|too many requests/i.test(text)) return "provider_limit";
  if (rejectedKey.test(text) || rejectedSignIn.test(text)) return "provider_auth";
  if (unreachable.test(text) || /network (?:error|request failed|connection)|networkerror/i.test(text)) return "model_server_offline";
}

export function modelFailure(text: string) {
  if (!modelRecoveryEnabled()) return { issue: undefined, state: failureState(text), signIn: signInRefused(text) };
  const issue = modelIssue(text);
  const state: ConnectionState | undefined = issue === "provider_auth" ? "keyRefused"
    : issue === "provider_limit" || issue === "model_credits" ? "limit" : issue === "model_server_offline" ? "unreachable" : undefined;
  return { issue, state, signIn: state === "keyRefused" };
}

export function differentModel(previous: ModelChoice, current: ModelChoice | null | undefined) {
  return !!current?.connectionId && (previous.provider !== current.provider || previous.modelId !== current.modelId ||
    !!previous.connectionId && previous.connectionId !== current.connectionId);
}

/** A bad key gets 401 or 403, and from Google and xAI a 400 (a plain list request has nothing else to be wrong). */
export const httpState = (status: number): ConnectionState => status === 400 || status === 401 || status === 403 ? "keyRefused" : status === 402 || status === 429 ? "limit" : "unreachable";
/** The email an account's token gives, with all but its first letter hidden. */
const maskedEmail = (email: string) => { const [name, domain] = email.split("@"); return name && domain ? `${name[0]}•••@${domain}` : undefined; };

/** Decision 0090 (slice C2): what a provider itself says about a key's plan, use and limits, only the fields it gave and in its own unit (USD). Never a label, account or workspace. */
export type ProviderReport = { at: number; plan?: "Free" | "Paid"; monthUsd?: number; limitUsd?: number; leftUsd?: number; resets?: "daily" | "weekly" | "monthly"; free?: { left: number; limit: number }; stale?: true };
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
/** OpenRouter's key request answers `{ data }`. A missing or unusable field is left out, never made zero. */
export function openRouterReport(body: unknown, at: number): ProviderReport | undefined {
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data !== "object") return undefined;
  const free = data.free_model_daily_requests as Record<string, unknown> | null | undefined, left = finite(free?.remaining), cap = finite(free?.limit);
  const monthUsd = finite(data.usage_monthly), limitUsd = finite(data.limit), leftUsd = finite(data.limit_remaining);
  const resets = data.limit_reset === "daily" || data.limit_reset === "weekly" || data.limit_reset === "monthly" ? data.limit_reset : undefined;
  return { at, ...typeof data.is_free_tier === "boolean" ? { plan: data.is_free_tier ? "Free" as const : "Paid" as const } : {},
    ...monthUsd !== undefined ? { monthUsd } : {}, ...limitUsd !== undefined ? { limitUsd } : {}, ...leftUsd !== undefined ? { leftUsd } : {}, ...resets ? { resets } : {},
    ...left !== undefined && cap !== undefined ? { free: { left, limit: cap } } : {} };
}
/** The providers whose check request also tells a key's plan and use. */
const reportParsers: Record<string, (body: unknown, at: number) => ProviderReport | undefined> = { openrouter: openRouterReport };
/** ChatGPT's plan and email, only where its access token carries them as claims (pi keeps no ID token, so the first real sign-in settles whether it does). */
function chatgptClaims(credential: Credential | undefined): { plan?: string; label?: string } {
  if (credential?.type !== "oauth") return {};
  try {
    const claims = JSON.parse(Buffer.from(String(credential.access).split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, any>;
    const plan = claims["https://api.openai.com/auth"]?.chatgpt_plan_type, email = claims["https://api.openai.com/profile"]?.email ?? claims.email;
    const label = typeof email === "string" ? maskedEmail(email) : undefined;
    return { ...typeof plan === "string" && plan ? { plan: plan[0]!.toUpperCase() + plan.slice(1) } : {}, ...label ? { label } : {} };
  } catch { return {}; }
}
const preferred = ["anthropic", "openai", "google", "openrouter", "deepseek", "xai", "mistral", "moonshotai", "zai", "groq"];
/** Providers whose model list answers without a key (found by asking each with none): it cannot tell a good key from a bad one. */
const publicLists = new Set(["huggingface", "nvidia", "vercel-ai-gateway"]);
const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export interface ModelInfo { id: string; name: string; contextWindow: number; maxTokens: number; reasoning: boolean; input: string[]; api: string;
  /** Decision 0090 (gate on): the levels this model supports as pi-ai gives them (`off` only where it can be turned off), present only when there is a choice to make. */
  thinkingLevels?: string[] }
export interface ProviderInfo { id: string; name: string; configured: boolean; custom: boolean; baseUrl: string; models: ModelInfo[]; adc?: VertexADCInfo;
  connectionId?: string; alias?: string; canAddKey?: true;
  /** Decision 0089 (gate on): the provider offers an account sign-in, and whether one is held (`signInAgain`: the last refresh was refused). `accountOnly` (0091): it takes no pasted key. */
  signIn?: true; account?: "signedIn" | "signInAgain"; accountOnly?: true;
  /** Decision 0090 (gate on): the last evidence about it; its plan where the provider or token reports one; and which one it is (a key's last four characters, an email masked). `checkable`: a held key whose provider has a request that tells a good key from a bad one. `reports`: that request also says its plan and use (OpenRouter), kept as a report. */
  status?: ConnectionStatus; plan?: string; label?: string; checkable?: true; reports?: true }

/** Decision 0082: on This iPhone, provider keys are kept in the Keychain (this device only) through the app, never in a file. */
type PhoneKeychain = { get(name: string): string | null; set(name: string, value: string): void };
const phoneKeychain = () => (globalThis as { __oxKeychain?: PhoneKeychain }).__oxKeychain;

class FileCredentials implements CredentialStore {
  private path: string;
  readonly adcFile: string | undefined;
  private values: Record<string, Credential> = {};
  private tail: Promise<unknown> = Promise.resolve();
  private needsSignIn = new Set<string>();
  private index?: ModelConnections;
  private readonly enabled = modelConnectionsEnabled();
  get bindings() { return this.index; }
  get connections() { return this.enabled ? this.index : undefined; }
  get locked() { return !!this.index && !this.enabled; }
  constructor(path: string, adcFile?: string) { this.path = path; this.adcFile = adcFile; }
  async load() {
    const keychain = phoneKeychain();
    this.values = keychain ? this.current() : await readJSON<Record<string, Credential>>(this.path, {});
    if (Object.hasOwn(this.values, connectionIndexKey)) {
      const stored = this.values[connectionIndexKey] as unknown as { format: number; entries: ModelConnection[] };
      if (stored?.format !== 1) throw new Error("Unknown Host model connection format");
      this.index = new ModelConnections(stored.entries);
      delete this.values[connectionIndexKey];
    }
  }

  async migrate(servers: string[]) {
    if (!this.enabled || this.index) return;
    const values: Record<string, Credential> = {};
    const entries = [...new Set([...Object.keys(this.values), ...servers])].map(provider => {
      const entry = { ...newConnection(provider), legacy: true as const };
      if (Object.hasOwn(this.values, provider)) values[slotOf(entry)] = this.values[provider]!;
      return entry;
    });
    if (entries.length) await this.write(values, new ModelConnections(entries));
    else this.index = new ModelConnections([]);
  }
  private raw: string | null = null;
  /** Decision 0085: on an iPhone, another core (an away space's) can change the Keychain's keys, so each read and each change starts from what it holds now. */
  private current() {
    const keychain = phoneKeychain();
    if (!keychain) return this.values;
    const raw = keychain.get("credentials") ?? "{}";
    if (raw !== this.raw) {
      try { this.values = JSON.parse(raw) as Record<string, Credential>; } catch { this.values = {}; }
      this.raw = raw;
    }
    return this.values;
  }
  private async write(values: Record<string, Credential>, index = this.index) {
    const keychain = phoneKeychain();
    if (keychain) keychain.set("credentials", JSON.stringify(values));
    else await writeJSON(this.path, index ? { ...values, [connectionIndexKey]: { format: 1, entries: index.entries } } : values);
    this.values = values;
    this.index = index;
  }
  private queued<T>(work: () => Promise<T>) {
    const next = this.tail.then(work);
    this.tail = next.catch(() => {});
    return next;
  }
  private slot(ref: string) {
    if (!this.index) return ref;
    const { provider, connectionId } = connectionSource(ref);
    if (this.locked && !this.index.find(provider)) return undefined;
    const connection = this.index.find(provider, connectionId);
    if (connection) return slotOf(connection);
    if (connectionId) throw connectionUnavailable();
    return undefined;
  }
  canAddKey(provider: string) { return this.connections?.canAddKey(provider, this.values); }
  checkChange(provider: string, change: ConnectionChange, type: Credential["type"]) {
    if (this.locked || !this.connections && (change.connectionId !== undefined || change.action !== undefined)) throw connectionConflict();
    return this.connections?.target(provider, change, type, this.values);
  }
  save(provider: string, credential: Credential, change: ConnectionChange, signal?: AbortSignal) {
    return this.queued(async () => {
      signal?.throwIfAborted();
      const values = { ...this.values };
      const { next, connection, replaced } = this.connections!.save(provider, change, credential, values);
      if (replaced) delete values[slotOf(replaced)];
      values[slotOf(connection)] = credential;
      await this.write(values, next);
      if (replaced) this.needsSignIn.delete(slotOf(replaced));
      this.needsSignIn.delete(slotOf(connection));
      return connection;
    });
  }
  addServer(provider: string, key?: string) {
    return this.queued(async () => {
      const index = this.connections!;
      if (index.active(provider).length) throw connectionConflict();
      const connection = newConnection(provider);
      const values = { ...this.values };
      if (key) values[slotOf(connection)] = { type: "api_key", key };
      await this.write(values, new ModelConnections([...index.entries, connection]));
      return connection;
    });
  }
  remove(connection: ModelConnection, keepServer = false) {
    return this.queued(async () => {
      const next = this.connections!.remove(connection);
      const { [slotOf(connection)]: _, ...values } = this.values;
      await this.write(values, keepServer ? new ModelConnections([...next.entries, newConnection(connection.provider)]) : next);
      this.needsSignIn.delete(slotOf(connection));
    });
  }
  rename(id: string, alias: unknown, verify?: () => Promise<void>) {
    return this.queued(async () => {
      if (verify) await verify();
      await this.write(this.values, this.connections!.rename(id, alias));
    });
  }
  async read(providerId: string) {
    const slot = this.slot(providerId);
    if (!slot) return undefined;
    if (connectionSource(providerId).provider === vertexProviderID) {
      const info = this.adcInfo();
      return info?.project && info.location && info.credentialState === "available" ? this.adcCredential(info.project, info.location) : undefined;
    }
    const value = this.current()[slot]; return value ? structuredClone(value) : undefined;
  }
  async list(): Promise<readonly CredentialInfo[]> {
    return Object.entries(this.current()).flatMap(([ref, value]) => {
      const { provider, connectionId } = connectionSource(ref);
      if (this.index && (!connectionId || this.slot(provider) !== ref)) return [];
      return [{ providerId: provider, type: value.type }];
    });
  }
  modify(providerId: string, change: (current: Credential | undefined) => Promise<Credential | undefined>) {
    return this.queued(async () => {
      if (this.index && (!connectionSource(providerId).connectionId || this.slot(providerId) !== providerId)) throw connectionConflict();
      const before = await this.read(providerId);
      let updated: Credential | undefined;
      try { updated = await change(before); }
      catch (error) { if (before?.type === "oauth" && authRejected(error)) this.needsSignIn.add(providerId); throw error; }
      if (updated === undefined) return this.read(providerId);
      if (providerId === vertexProviderID && !this.adcBinding(updated)) throw new OxError("invalid_argument", "Configure the explicit Host ADC connection in Models settings.");
      await this.write({ ...this.current(), [providerId]: updated });
      this.needsSignIn.delete(providerId);
      return structuredClone(updated);
    });
  }
  delete(providerId: string) {
    return this.queued(async () => {
      if (this.index) throw connectionConflict();
      const values = this.current();
      this.needsSignIn.delete(providerId);
      if (!(providerId in values)) return;
      const { [providerId]: _, ...rest } = values;
      await this.write(rest);
    });
  }
  has(providerId: string) { const value = this.peek(providerId); return value?.type === "api_key" && !!value.key; }
  /** The saved credential as it stands, for the synchronous views of what an account can use. */
  peek(providerId: string) {
    const slot = this.slot(providerId);
    return slot && Object.hasOwn(this.current(), slot) ? this.current()[slot] : undefined;
  }
  /** Decision 0089: an account (an OAuth sign-in) is held for this provider; `signInAgain` once a refresh was refused. */
  account(providerId: string): "signedIn" | "signInAgain" | undefined {
    return this.peek(providerId)?.type !== "oauth" ? undefined : this.needsSignIn.has(this.slot(providerId)!) ? "signInAgain" : "signedIn";
  }
  markSignInAgain(providerId: string) { if (this.peek(providerId)?.type === "oauth") this.needsSignIn.add(this.slot(providerId)!); }
  clearSignInAgain(providerId: string) { this.needsSignIn.delete(this.slot(providerId)!); }
  private adcBinding(value?: Credential) {
    const env = value?.env;
    if (!this.adcFile || value?.type !== "api_key" || value.key !== undefined || !env || typeof env !== "object" || Array.isArray(env)
      || Object.keys(env).length !== 3 || !("GOOGLE_APPLICATION_CREDENTIALS" in env) || env.GOOGLE_APPLICATION_CREDENTIALS !== this.adcFile
      || !("GOOGLE_CLOUD_PROJECT" in env) || !("GOOGLE_CLOUD_LOCATION" in env)) return undefined;
    const input = { project: env.GOOGLE_CLOUD_PROJECT, location: env.GOOGLE_CLOUD_LOCATION };
    return Value.Check(adcSchema, input) ? input : undefined;
  }
  private adcCredential(project: string, location: string): Credential {
    return { type: "api_key", env: { GOOGLE_CLOUD_PROJECT: project, GOOGLE_CLOUD_LOCATION: location, GOOGLE_APPLICATION_CREDENTIALS: this.adcFile! } };
  }
  adcInfo(): VertexADCInfo | undefined {
    if (!this.adcFile) return undefined;
    const active = this.connections?.sole(vertexProviderID);
    const stored = this.peek(active ? slotOf(active) : vertexProviderID), binding = this.adcBinding(stored);
    return { project: binding?.project ?? null, location: binding?.location ?? null,
      credentialState: stored && !binding ? "invalid" : adcFileState(this.adcFile) };
  }
  adcFileExists(path: string) {
    const info = this.adcInfo();
    return path === this.adcFile && !!info?.project && !!info.location && info.credentialState === "available";
  }
  async setADC(value: unknown, change: ConnectionChange) {
    if (!this.adcFile) throw new OxError("not_supported", "Explicit Google Cloud ADC is disabled on this Host.");
    if (value === null) {
      if (this.connections) await this.remove(this.connections.require(vertexProviderID, change.connectionId));
      else await this.delete(vertexProviderID);
      return;
    }
    if (!Value.Check(adcSchema, value)) throw new OxError("invalid_argument", "Provide only a valid Google Cloud project ID and inference location.");
    if (adcFileState(this.adcFile) !== "available") throw new OxError("unavailable", "The private Host ADC file is missing, insecure or unavailable. Complete the approved Host-side ADC setup first.");
    const credential = this.adcCredential(value.project, value.location);
    if (this.connections) await this.save(vertexProviderID, credential, change);
    else await this.modify(vertexProviderID, async () => credential);
  }
}

const information = (model: Model<Api>): ModelInfo => {
  const levels = modelChoiceEnabled() ? getSupportedThinkingLevels(model) : [];
  return { id: model.id, name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens, reasoning: model.reasoning, input: [...model.input], api: model.api,
    ...(levels.length > 1 ? { thinkingLevels: levels } : {}) };
};

export class Providers {
  readonly models: MutableModels;
  private readonly authContext: { env(): Promise<undefined>; fileExists(path: string): Promise<boolean> };
  private credentials: FileCredentials;
  private machines = new Map<string, LocalMachine>();
  private builtins: ReadonlyMap<string, Provider>;
  private saved = new Map<string, ProviderDefinition>();
  private definitionsPath = "";
  private counted: ((message: AssistantMessage) => void) | undefined;
  private statuses = new Map<string, ConnectionStatus>();
  private reported = new Map<string, ProviderReport>();
  onStatus?: () => void;

  private constructor(credentials: FileCredentials) {
    this.credentials = credentials;
    this.authContext = { env: async () => undefined, fileExists: async path => credentials.adcFileExists(path) };
    const models = builtinModels({ credentials, authContext: this.authContext });
    this.models = modelConnectionsEnabled() || credentials.locked ? this.connectedModels(models) : modelUsageEnabled() ? withUsage(models, message => this.counted?.(message)) : models;
    this.builtins = new Map(models.getProviders().map(provider => [provider.id, provider]));
  }

  get connections() { return this.credentials.connections; }
  get connectionsLocked() { return this.credentials.locked; }
  get profileConnections() {
    if (!this.credentials.bindings) return undefined;
    return {
      reference: (choice: ModelChoice) => {
        const bindings = this.credentials.bindings!;
        if (this.connectionsLocked) return slotOf(bindings.require(choice.provider));
        if (!choice.connectionId) throw connectionUnavailable();
        return slotOf(bindings.require(choice.provider, choice.connectionId));
      },
      source: (ref: string) => {
        const { provider, connectionId } = connectionSource(ref);
        const id = connectionId ?? this.connections?.legacy(provider)?.id;
        return this.connections && id ? { provider, connectionId: id } : { provider };
      },
    };
  }

  profileModel(ref: string, modelId: string) {
    const { provider, connectionId } = connectionSource(ref);
    const id = connectionId ?? this.credentials.bindings?.legacy(provider)?.id;
    return id ? this.models.getModel(connectionRef(provider, id), modelId) : undefined;
  }

  private connectedModels(models: MutableModels): MutableModels {
    return new Proxy(models, { get: (target, key) => {
      if (key === "getModel") return (ref: string, id: string) => {
        const { provider, connectionId } = connectionSource(ref), connection = this.credentials.bindings?.find(provider, connectionId);
        if (!connection || !this.configured(provider, connection.id)) return undefined;
        const model = this.offered(provider, connection.id).find(entry => entry.id === id);
        return model ? { ...model, connectionId: connection.id } : undefined;
      };
      if (requests.has(key) || key === "streamDeferred" || key === "fetchDeferred" || key === "cancelDeferred") {
        return (selection: Model<Api> & { connectionId?: string }, ...args: unknown[]) => {
          const connection = this.credentials.bindings!.require(selection.provider, selection.connectionId);
          const model = this.offered(connection.provider, connection.id).find(entry => entry.id === selection.id);
          if (!model || !this.configured(connection.provider, connection.id)) throw connectionUnavailable();
          const requested = (args[1] as { reasoning?: ModelChoice["thinkingLevel"] } | undefined)?.reasoning;
          const scoped = this.forConnection(connection, model.id, requested && thinkingLevels.includes(requested) ? requested : undefined);
          return Reflect.get(scoped, key).call(scoped, model, ...args);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  }

  private forConnection(connection: ModelConnection, modelId: string, thinkingLevel?: ModelChoice["thinkingLevel"]) {
    const ref = slotOf(connection);
    const scoped = createModels({ authContext: this.authContext, credentials: {
      read: () => this.credentials.read(ref), modify: (_, change) => this.credentials.modify(ref, change),
      list: async () => [], delete: async () => { throw connectionConflict(); },
    } });
    scoped.setProvider(this.listed(connection.provider)!);
    return withUsage(scoped, message => {
      if (message.stopReason === "deferred") return;
      this.counted?.({ ...message, provider: ref, model: modelId, thinkingLevel });
      if (!this.credentials.bindings?.find(connection.provider, connection.id) || message.stopReason === "aborted") return;
      const failed = message.stopReason === "error", error = message.errorMessage ?? "";
      const previous = this.account(ref), before = this.status(ref);
      const failure = failed ? modelFailure(error) : undefined;
      if (failure && !failure.state && modelRecoveryEnabled()) return;
      if (previous && !failed) this.clearSignInAgain(ref);
      else if (previous && failure?.signIn) this.markSignInAgain(ref);
      const state = failure ? failure.state : "working";
      if (state) this.setStatus(ref, state === "unreachable" && isLocalProvider(connection.provider) ? "serverDown" : state, Date.now(), { modelId, thinkingLevel });
      if (this.status(ref)?.state !== before?.state || before?.modelId !== modelId || before?.thinkingLevel !== thinkingLevel || this.account(ref) !== previous || failed && previous) this.onStatus?.();
    });
  }

  /** Decision 0090: where each request's reply is counted (the Host's usage ledger). */
  counting(record: ((message: AssistantMessage) => void) | undefined) { this.counted = record; }

  static async open(path: string, machines: readonly LocalMachine[] = [], options: { vertexADC?: boolean } = {}) {
    const credentials = new FileCredentials(path, options.vertexADC ? join(dirname(path), "google-adc", "application_default_credentials.json") : undefined);
    await credentials.load();
    const providers = new Providers(credentials);
    providers.setMachines(machines);
    providers.definitionsPath = join(dirname(path), "providers.json");
    const stored = await readJSON<{ providers?: unknown }>(providers.definitionsPath, {});
    for (const value of Array.isArray(stored.providers) ? stored.providers : []) {
      try {
        const definition = validateDefinition(value);
        hostSupport(definition, false);
        if (!providers.reserved(definition.id)) providers.register(definition);
      } catch {}
    }
    await credentials.migrate([...machines.map(machine => machine.id), ...[...providers.saved.keys()].filter(id => providers.authKind(id) !== "required")]);
    return providers;
  }

  private register(definition: ProviderDefinition) {
    this.saved.set(definition.id, definition);
    this.models.setProvider(definitionProvider(definition));
  }

  private async persistDefinitions() {
    await writeJSON(this.definitionsPath, { format: 1, providers: [...this.saved.values()] });
  }

  reserved(id: string) { return isLocalProvider(id) || this.builtins.has(id); }
  builtin(id: string) { return this.builtins.get(id); }
  listed(id: string) {
    const provider = this.models.getProvider(id);
    return provider && this.eligible(provider) ? provider : undefined;
  }
  definition(id: string) { const definition = this.saved.get(id); return definition && structuredClone(definition); }

  async saveDefinition(definition: ProviderDefinition) {
    if (this.reserved(definition.id)) throw new Error(`${definition.id} is a built-in provider on this Host; save the definition under a new id`);
    if (!this.saved.has(definition.id) && this.saved.size >= 50) throw new Error("This Host keeps at most 50 saved providers");
    const previous = this.saved.get(definition.id);
    const endpoint = (value: ProviderDefinition) => JSON.stringify([value.url, value.api, value.auth]);
    if (this.connectionsLocked || this.connections && (previous ? endpoint(previous) !== endpoint(definition) : this.connections.active(definition.id).length)) throw connectionConflict();
    if (!this.connections && (!previous || endpoint(previous) !== endpoint(definition))) await this.credentials.delete(definition.id);
    this.register(structuredClone(definition));
    try { await this.persistDefinitions(); }
    catch (error) {
      if (previous) this.register(previous); else { this.saved.delete(definition.id); this.models.deleteProvider(definition.id); }
      throw error;
    }
    if (this.connections && !previous && this.authKind(definition.id) !== "required") await this.credentials.addServer(definition.id);
  }

  async deleteDefinition(id: string) {
    if (this.connectionsLocked) throw connectionConflict();
    const connection = this.connections?.sole(id);
    if (!this.saved.delete(id)) throw new Error(`Provider has no saved override: ${id}`);
    this.models.deleteProvider(id);
    await this.persistDefinitions();
    if (connection) await this.credentials.remove(connection);
    else if (!this.connections) await this.credentials.delete(id);
  }

  authKind(id: string): "none" | "optional" | "required" {
    if (isLocalProvider(id)) return "optional";
    const definition = this.saved.get(id);
    if (!definition) return "required";
    return definition.auth.kind === "none" ? "none" : definition.auth.optional ? "optional" : "required";
  }

  setMachines(machines: readonly LocalMachine[]) {
    for (const id of this.machines.keys()) if (!machines.some(machine => machine.id === id)) this.models.deleteProvider(id);
    this.machines = new Map(machines.map(machine => [machine.id, machine]));
    for (const machine of machines) {
      const baseUrl = machine.baseUrl.replace(/\/+$/, "");
      const contextWindow = machine.contextWindow ?? 131_072, maxTokens = machine.contextWindow ? Math.min(16_384, Math.floor(machine.contextWindow / 4)) : 8_192;
      this.models.setProvider(withSampling(createProvider({ id: machine.id, name: machine.name || "Local machine", baseUrl,
        auth: { apiKey: { name: "Optional API key", resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key || "none" }, source: "OpenOx Host" }) } },
        models: machine.models.map(id => ({ id, name: id, api: "openai-completions", provider: machine.id, baseUrl, reasoning: false, input: machine.images ? ["text", "image"] : ["text"],
          contextWindow, maxTokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
        api: openAICompletionsApi() })));
    }
  }

  private eligible(provider: Provider) {
    if (this.usesADC(provider.id)) return true;
    if (this.saved.has(provider.id)) return true;
    if (isLocalProvider(provider.id)) return this.machines.has(provider.id);
    return (!excluded.has(provider.id) || (provider.id === copilotProviderID && copilotSignInEnabled())) && !!provider.auth.apiKey && !!provider.baseUrl;
  }

  /** The models a person can use through a provider. GitHub Copilot's are the account's own (pi's filter over the saved sign-in), not its whole catalog. */
  private offered(providerId: string, connectionId?: string): readonly Model<Api>[] {
    const models = this.models.getModels(providerId);
    if (providerId !== copilotProviderID) return models;
    const credential = this.credentials.peek(connectionId ? connectionRef(providerId, connectionId) : providerId);
    return credential ? this.models.getProvider(providerId)?.filterModels?.(models, credential) ?? models : models;
  }

  /** This Host's own Gemini access for Google Search: the Vertex login, else a saved Gemini API key. */
  async googleAccess(): Promise<{ project: string; location: string; keyFile: string } | { apiKey: string } | undefined> {
    const info = this.credentials.adcInfo();
    if (info?.project && info.location && info.credentialState === "available" && this.credentials.adcFile) return { project: info.project, location: info.location, keyFile: this.credentials.adcFile };
    const key = await this.credentials.read("google");
    return key?.type === "api_key" && typeof key.key === "string" && key.key ? { apiKey: key.key } : undefined;
  }

  /** A saved API key for a built-in provider (for its own search tool), never a custom endpoint's. */
  async apiKey(providerId: string) {
    if (this.saved.has(providerId) || isLocalProvider(providerId)) return undefined;
    const key = await this.credentials.read(providerId);
    return key?.type === "api_key" && typeof key.key === "string" && key.key ? key.key : undefined;
  }

  configured(providerId: string, connectionId?: string) {
    const bindings = this.credentials.bindings;
    if (bindings && (!this.listed(providerId) || !bindings.find(providerId, connectionId) || this.connectionsLocked && !bindings.find(providerId))) return false;
    if (this.usesADC(providerId)) {
      const info = this.credentials.adcInfo();
      return !!info?.project && !!info.location && info.credentialState === "available";
    }
    const ref = connectionId ? connectionRef(providerId, connectionId) : providerId;
    if (this.saved.has(providerId)) return this.authKind(providerId) !== "required" || this.credentials.has(ref);
    if (isLocalProvider(providerId)) return this.machines.has(providerId);
    return !accountOnly(providerId) && this.credentials.has(ref) || providerSignInEnabled() && accountLogin(providerId) && this.credentials.account(ref) !== undefined;
  }

  /** Decision 0089: how an account stands for this provider; undefined when none is held. */
  account(providerId: string) { return this.credentials.account(providerId); }
  /** The stored OAuth credential, for the Host's own sign-out and revocation. Never sent to a client. */
  async accountCredential(providerId: string) {
    const credential = await this.credentials.read(providerId);
    return credential?.type === "oauth" ? credential : undefined;
  }
  async removeAccount(providerId: string, connectionId?: unknown) {
    if (this.connections) {
      const connection = this.connections.require(providerId, connectionId);
      if (!this.account(slotOf(connection))) throw connectionConflict();
      await this.credentials.remove(connection);
      this.forget(slotOf(connection));
    } else {
      if (connectionId !== undefined) throw connectionConflict();
      await this.credentials.delete(providerId);
      this.forget(providerId);
    }
  }
  checkSignIn(provider: string, change: ConnectionChange) {
    return this.credentials.checkChange(provider, change, "oauth");
  }
  signInModels(provider: string) {
    if (!this.connections) return this.models;
    const models = createModels({ authContext: this.authContext });
    models.setProvider(this.listed(provider)!);
    return models;
  }
  async saveSignIn(provider: string, credential: Credential, change: ConnectionChange, signal: AbortSignal) {
    if (credential.type !== "oauth" || !providerSignInEnabled() || !accountLogin(provider) || !this.listed(provider)) throw connectionConflict();
    const connection = await this.credentials.save(provider, credential, change, signal);
    if (typeof change.connectionId === "string") this.forget(connectionRef(provider, change.connectionId));
    return connection.id;
  }
  renameConnection(id: string, alias: unknown, verify?: () => Promise<void>) { return this.credentials.rename(id, alias, verify); }
  /** A run on an account's provider was refused for its sign-in (a refused refresh is noticed by the store itself). */
  markSignInAgain(providerId: string) { this.credentials.markSignInAgain(providerId); }
  clearSignInAgain(providerId: string) { this.credentials.clearSignInAgain(providerId); }

  /** Decision 0090 (gate on): what the evidence last said about a connection, in memory only: after a restart a key is Not checked yet. */
  status(id: string) { return this.statuses.get(id); }
  private current(ref: string) {
    const { provider, connectionId } = connectionSource(ref);
    return !connectionId || !!this.credentials.bindings?.find(provider, connectionId);
  }
  setStatus(id: string, state: ConnectionState, at = Date.now(), model?: Pick<ModelChoice, "modelId" | "thinkingLevel">) {
    if (this.current(id)) this.statuses.set(id, { state, at, ...model });
  }
  /** A replaced or removed key, or a sign-out, starts again from nothing. */
  private forget(id: string) { this.statuses.delete(id); this.reported.delete(id); }
  /** Decision 0090 (slice C2): what a provider reported of a key's plan and use, as of the last read that worked. */
  reports() { return [...this.reported].map(([id, report]) => {
    const source = connectionSource(id);
    return source.connectionId ? { id: source.connectionId, ...source, ...report } : { id, ...report };
  }); }
  /** A check answered: the provider's own parser reads the report from the body. Where there is no usable one, the last report stays and is marked out of date. */
  readReport(id: string, body: unknown, at = Date.now()) {
    if (!this.current(id)) return;
    const report = reportParsers[connectionSource(id).provider]?.(body, at);
    if (report) this.reported.set(id, report); else this.staleReport(id);
  }
  staleReport(id: string) { const last = this.reported.get(id); if (last && !last.stale) this.reported.set(id, { ...last, stale: true }); }
  reporting(id: string) { return id in reportParsers; }
  /** The one request that proves a key works: the provider's model list by its own kind of API. Nothing where the list answers without a key (it cannot tell a good key from a bad one) or where a lookalike API's own header is not known; OpenRouter's own key request stands in for its public list. */
  checkRequest(id: string, key: string): { url: string; headers: Record<string, string> } | undefined {
    const model = this.models.getModels(id)[0];
    const base = model?.baseUrl.replace(/\/+$/, "");
    if (!model || !base || /[{}]/.test(base) || publicLists.has(id)) return undefined;
    if (id === "openrouter") return { url: `${base}/v1/key`, headers: { authorization: `Bearer ${key}` } };
    switch (model.api) {
      case "openai-completions": case "openai-responses": return { url: `${base}/models`, headers: { authorization: `Bearer ${key}` } };
      case "anthropic-messages": return id === "anthropic" ? { url: `${base}/v1/models`, headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } } : undefined;
      case "google-generative-ai": return { url: `${base}/models?pageSize=1`, headers: { "x-goog-api-key": key } };
      case "mistral-conversations": return { url: `${base}/v1/models`, headers: { authorization: `Bearer ${key}` } };
      default: return undefined;
    }
  }
  private describe(id: string, ref: string) {
    const status = this.statuses.get(ref), credential = this.credentials.peek(ref);
    const own = id === "openai" ? chatgptClaims(credential) : {};
    const label = credential?.type === "api_key" && credential.key && credential.key.length > 4 ? `…${credential.key.slice(-4)}` : own.label;
    const held = credential?.type === "api_key" && !!credential.key, plan = own.plan ?? this.reported.get(ref)?.plan;
    return { ...status ? { status } : {}, ...label ? { label } : {}, ...plan ? { plan } : {},
      ...held && this.checkRequest(id, "") ? { checkable: true as const } : {}, ...held && this.reporting(id) ? { reports: true as const } : {} };
  }

  catalog(): ProviderInfo[] {
    const rank = (id: string) => { const index = preferred.indexOf(id); return index < 0 ? preferred.length : index; };
    return this.models.getProviders().filter(provider => this.eligible(provider))
      .flatMap(provider => {
        const rows = this.connections?.active(provider.id);
        return (rows?.length ? rows : [undefined]).map(connection => {
          const ref = connection ? slotOf(connection) : provider.id, configured = this.configured(provider.id, connection?.id);
          const account = this.account(ref);
          return { id: provider.id, name: provider.name, configured, custom: isLocalProvider(provider.id),
            ...(connection ? { connectionId: connection.id, ...(connection.alias ? { alias: connection.alias } : {}),
              ...(this.credentials.canAddKey(provider.id) ? { canAddKey: true as const } : {}) } : {}),
            baseUrl: this.usesADC(provider.id) ? "https://aiplatform.googleapis.com" : provider.baseUrl ?? "",
            models: configured ? this.offered(provider.id, connection?.id).map(information) : [],
            ...(this.usesADC(provider.id) ? { adc: this.credentials.adcInfo() } : {}),
            ...(providerSignInEnabled() && accountLogin(provider.id) ? { signIn: true as const, ...(account ? { account } : {}),
              ...(accountOnly(provider.id) ? { accountOnly: true as const } : {}) } : {}),
            ...(modelChoiceEnabled() ? this.describe(provider.id, ref) : {}) };
        });
      })
      .sort((a, b) => Number(b.custom) - Number(a.custom) || rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  }

  available(): ModelChoice[] {
    return this.catalog().filter(provider => provider.configured).flatMap(provider => provider.models.map(model => ({
      provider: provider.id, modelId: model.id, ...(provider.connectionId ? { connectionId: provider.connectionId } : {}) })));
  }

  boundChoice(choice: ModelChoice): ModelChoice {
    if (choice.connectionId !== undefined) return choice;
    const connection = this.credentials.bindings?.legacy(choice.provider);
    return connection ? { ...choice, connectionId: connection.id } : choice;
  }

  modelFor(choice: ModelChoice) {
    if (!this.connections) return this.models.getModel(choice.provider, choice.modelId);
    const { provider, modelId, connectionId } = this.boundChoice(choice);
    return connectionId ? this.models.getModel(connectionRef(provider, connectionId), modelId) : undefined;
  }

  savedChoice(choice: ModelChoice) {
    const bound = this.boundChoice(choice);
    if (this.credentials.bindings && !bound.connectionId) return undefined;
    if (this.connectionsLocked && this.credentials.bindings?.find(choice.provider)?.id !== bound.connectionId) return undefined;
    try { return this.validChoice(this.connectionsLocked ? { ...bound, connectionId: undefined } : bound, { clamp: true }); }
    catch { return undefined; }
  }

  /** `clamp` (a choice kept earlier, such as a Combine package's default or a goal's model): with the gate on, a level the model lacks moves to the closest one instead of being refused. */
  validChoice(choice: unknown, options: { clamp?: boolean } = {}): ModelChoice {
    const value = choice as Partial<ModelChoice> | null;
    if (!value || typeof value.provider !== "string" || typeof value.modelId !== "string") throw new Error("Choose a provider and model");
    if (!this.connections && value.connectionId !== undefined) throw connectionUnavailable();
    const connection = this.connections?.require(value.provider, value.connectionId);
    const offered = this.configured(value.provider, connection?.id) && this.offered(value.provider, connection?.id).find(model => model.id === value.modelId);
    if (!offered) throw new Error(`Model ${value.provider}/${value.modelId} is not available; add its key in Settings`);
    if (value.thinkingLevel !== undefined && !(thinkingLevels as readonly string[]).includes(value.thinkingLevel)) throw new Error("Invalid reasoning level");
    const kept = { provider: value.provider, modelId: value.modelId, ...(connection ? { connectionId: connection.id } : {}) };
    if (!value.thinkingLevel || value.thinkingLevel === "off") return kept;
    // Decision 0090: "off" above is always allowed (nothing is sent), even for a model that cannot be turned off; a level has to be one the model supports.
    const model = modelChoiceEnabled() ? offered : undefined;
    if (model && !getSupportedThinkingLevels(model).includes(value.thinkingLevel)) {
      if (!options.clamp) throw new Error("That model doesn't have that reasoning level.");
      const closest = clampThinkingLevel(model, value.thinkingLevel);
      return closest === "off" ? kept : { ...kept, thinkingLevel: closest };
    }
    return { ...kept, thinkingLevel: value.thinkingLevel };
  }

  /** Decision 0090 (gate on): a model change that names no level keeps the chosen one, moved to the closest the new model has; a chat with none keeps none. */
  choose(choice: unknown, previous?: ModelChoice | null): ModelChoice {
    const value = choice as Partial<ModelChoice> | null;
    if (!modelChoiceEnabled() || !previous?.thinkingLevel || !value || typeof value !== "object" || value.thinkingLevel !== undefined) return this.validChoice(choice);
    return this.validChoice({ ...value, thinkingLevel: previous.thinkingLevel }, { clamp: true });
  }

  async setKey(providerId: string, key: string | null, change: ConnectionChange = {}, verify?: (key: string) => Promise<void>) {
    if (this.usesADC(providerId)) throw new OxError("invalid_argument", "This provider uses Google Cloud ADC, not an API key. Use its ADC setup in Models settings.");
    const provider = this.models.getProvider(providerId);
    if (!provider || !this.eligible(provider)) throw new Error("Unknown provider");
    if (accountOnly(providerId)) throw new Error("GitHub Copilot signs in with your GitHub account, not a key");
    if (key === null) {
      if (this.connections) {
        const connection = this.connections.require(providerId, change.connectionId);
        if (!this.credentials.has(slotOf(connection))) throw connectionConflict();
        await this.credentials.remove(connection, this.authKind(providerId) !== "required");
        this.forget(slotOf(connection));
      } else {
        if (change.connectionId !== undefined) throw connectionConflict();
        await this.credentials.delete(providerId);
        this.forget(providerId);
      }
      return;
    }
    const trimmed = key.trim();
    if (!trimmed || trimmed.length > 4_096 || /\s/.test(trimmed)) throw new Error("Enter the provider's API key");
    this.credentials.checkChange(providerId, change, "api_key");
    if (verify) await verify(trimmed);
    if (this.connections) {
      await this.credentials.save(providerId, { type: "api_key", key: trimmed }, change);
      if (typeof change.connectionId === "string") this.forget(connectionRef(providerId, change.connectionId));
    } else {
      this.forget(providerId);
      await this.credentials.modify(providerId, async () => ({ type: "api_key", key: trimmed }));
    }
  }

  async addServer(id: string, key?: string) {
    if (this.connectionsLocked) throw connectionConflict();
    if (!this.connections) return;
    if (key && (key.length > 4_096 || /\s/.test(key))) throw new Error("Enter the provider's API key");
    await this.credentials.addServer(id, key);
  }

  async removeServer(id: string, connectionId?: unknown) {
    if (this.connections) {
      const connection = this.connections.require(id, connectionId);
      await this.credentials.remove(connection);
      this.forget(slotOf(connection));
    } else {
      if (connectionId !== undefined || this.connectionsLocked) throw connectionConflict();
      await this.setKey(id, null);
    }
  }

  hasKey(providerId: string, connectionId?: string) { return this.credentials.has(connectionId ? connectionRef(providerId, connectionId) : providerId); }
  /** Decision 0083 (part 1b): one of OpenOx's own providers, not a custom endpoint (Apple's model on This iPhone is one) or a local machine. */
  builtIn(providerId: string) { return this.builtins.has(providerId); }
  /** Decision 0083: the built-in providers with an API key here, by name (a custom provider's address belongs to its device). Never the keys. */
  async keyedProviders() {
    return (await this.credentials.list()).flatMap(({ providerId, type }) => {
      const provider = type === "api_key" ? this.builtins.get(providerId) : undefined;
      return provider ? [{ provider: providerId, label: provider.name }] : [];
    });
  }
  /** A provider whose models can't call tools (saved with `tools: false`). */
  plain(providerId: string) { return this.machines.get(providerId)?.tools === false; }
  usesADC(providerId: string) { return providerId === vertexProviderID && this.credentials.adcFile !== undefined; }
  adcInfo() { return this.credentials.adcInfo(); }
  setADC(value: unknown, change: ConnectionChange = {}) { return this.credentials.setADC(value, change); }
  async key(providerId: string, connectionId?: string) {
    const credential = await this.credentials.read(connectionId ? connectionRef(providerId, connectionId) : providerId);
    return credential?.type === "api_key" ? credential.key : undefined;
  }
  /** Decision 0082 (12b): where a model without tools answers, for This iPhone's structured proposal call. */
  async plainEndpoint(providerId: string) {
    const machine = this.machines.get(providerId);
    return machine?.tools === false ? { baseUrl: machine.baseUrl.replace(/\/+$/, ""), key: await this.key(providerId) } : undefined;
  }

  rows() {
    return this.catalog().filter(provider => provider.configured).map(provider => ({
      id: provider.id, displayName: provider.name, regions: ["global"], supportsTools: !this.plain(provider.id), reasoningPolicy: provider.models.some(model => model.reasoning) ? "levels" : "none",
      credentialID: provider.connectionId ?? provider.id, endpoint: provider.baseUrl,
      models: provider.models.map(model => ({ id: model.id, providerModelID: model.id, displayName: model.name, maxTokens: model.maxTokens, maxContext: model.contextWindow,
        supportsTools: !this.plain(provider.id), reasoning: model.reasoning, reasoningEfforts: model.reasoning ? ["minimal", "low", "medium", "high"] : [],
        inputModalities: model.input, outputModalities: ["text"], wireProtocol: model.api })),
    }));
  }
}

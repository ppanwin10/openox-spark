import type { AuthEvent, AuthInteraction, AuthPrompt, Credential } from "@earendil-works/pi-ai";
import { HTTPError } from "./http";
import type { Logger } from "./logs";
import { accountLogin, copilotProviderID, type Providers } from "./providers";
import { slotOf, type ConnectionChange } from "./model-connections";

export type SignInState = "waiting" | "signedIn" | "failed" | "cancelled";
export interface SignInView {
  connectionId?: string;
  session: string; provider: string; state: SignInState; authUrl: string | null; opened: boolean; needsCode: boolean; replaces: "key" | null;
  /** Decision 0091: GitHub Copilot's device code, while the person has yet to enter it; `expiresIn` is the seconds left. Never GitHub's secret device code. */
  device?: { code: string; uri: string; expiresIn: number };
  /** Why it failed, for the page to word: noPlanUsage, declined, portInUse, timeout, noCopilot, noModels, unreachable or failed. */
  code?: string; reason?: string;
}
export type Revocation = "confirmed" | "pending" | "notOffered";

export interface SignInDeps {
  providers: Providers; logs: Logger;
  openURL(url: string): Promise<void>; deviceID(): Promise<string>; changed(): Promise<void>;
}

interface Session {
  connectionId?: string; saving?: boolean;
  id: string; owner: string; provider: string; state: SignInState; authUrl: string | null; opened: boolean; replaces: "key" | null; code?: string; reason?: string;
  device?: { code: string; uri: string; expiresAt: number };
  controller: AbortController; manual?: { resolve(value: string): void; reject(error: Error): void }; ready(): void;
}

const openAIConfiguration = "https://auth.openai.com/.well-known/openid-configuration";
const gitHubDevicePage = "https://github.com/login/device";
const keepFinishedMs = 120_000;
const openWaitMs = 2_000;
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const retryMs = () => Math.max(1, Number(process.env.OPENOX_SIGNIN_RETRY_MS ?? 2_000) || 2_000);
const scrub = (message: string) => message.replace(/[A-Za-z0-9_.\-]{40,}/g, "…");

/** A failure the Host knows the cause of, so the page need not guess it from provider text. */
class Refused extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.code = code; } }
const noCopilot = "This GitHub account doesn't have an active Copilot plan, or Copilot isn't turned on for it.";

/** The device page is always GitHub's own: the person is told to type a code there, so no other address is offered. */
function gitHubPage(uri: string) {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && url.hostname === "github.com" ? url.href : gitHubDevicePage;
  } catch { return gitHubDevicePage; }
}

function classify(error: unknown, providerId = ""): { code: string; reason: string } {
  if (error instanceof Refused) return { code: error.code, reason: error.message };
  const message = scrub(error instanceof Error ? error.message : String(error));
  if (/did not include chatgpt\.tokens\.use\.direct/i.test(message)) return { code: "noPlanUsage", reason: "This ChatGPT account has no plan usage to share. Plus or Pro is needed." };
  if (/access_denied/i.test(message)) return { code: "declined", reason: "Sign-in was cancelled. Nothing was saved." };
  if (/port \d+ is in use|EADDRINUSE/i.test(message)) return { code: "portInUse", reason: "Another sign-in is open on this computer (port 1455). Finish or cancel it, then try again." };
  if (/timed out|timeout|expired_token/i.test(message)) return { code: "timeout", reason: "Sign-in took too long. Try again." };
  if (providerId === copilotProviderID) {
    if (/^(?:403|404)\b/.test(message)) return { code: "noCopilot", reason: noCopilot };
    if (/^5\d\d\b|fetch failed|network|connect|econn|enotfound|eai_again|socket|reset|offline/i.test(message)) return { code: "unreachable", reason: "Couldn't reach GitHub from this computer. Check the connection and try again." };
  }
  return { code: "failed", reason: message.slice(0, 200) };
}

/** Decision 0087: OpenAI is asked to end a ChatGPT sign-in by reading its published revocation endpoint and posting the refresh token. */
async function revokeChatGPT(credential: { refresh: string; clientId?: unknown }) {
  const clientId = typeof credential.clientId === "string" ? credential.clientId : "";
  if (!credential.refresh) return true;
  if (!clientId) return false;
  const configuration = await fetch(openAIConfiguration, { signal: AbortSignal.timeout(10_000) });
  if (!configuration.ok) return false;
  const published = (await configuration.json() as { revocation_endpoint?: unknown }).revocation_endpoint;
  const endpoint = new URL(typeof published === "string" ? published : "");
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "auth.openai.com") return false;
  const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ token: credential.refresh, token_type_hint: "refresh_token", client_id: clientId }), signal: AbortSignal.timeout(10_000) });
  return response.status === 200;
}

/** Decisions 0087 and 0089: a person signs in to a provider's account from any device; the Host runs the provider's flow with pi-ai and opens the page on its own computer. */
export class SignIns {
  private deps: SignInDeps;
  private sessions = new Map<string, Session>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private deviceIDPromise?: Promise<string>;

  constructor(deps: SignInDeps) { this.deps = deps; }

  private lookup(owner: string, id: string) {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) throw new HTTPError(404, "That sign-in isn't open");
    return session;
  }

  private view(session: Session): SignInView {
    return { session: session.id, provider: session.provider, state: session.state, authUrl: session.authUrl, opened: session.opened,
      ...(session.connectionId ? { connectionId: session.connectionId } : {}),
      needsCode: session.state === "waiting" && !!session.manual, replaces: session.replaces,
      ...(session.device && session.state === "waiting" ? { device: { code: session.device.code, uri: session.device.uri, expiresIn: Math.max(0, Math.round((session.device.expiresAt - Date.now()) / 1000)) } } : {}),
      ...(session.code ? { code: session.code } : {}), ...(session.reason ? { reason: session.reason } : {}) };
  }

  private later(delay: number, work: () => void) {
    const timer = setTimeout(() => { this.timers.delete(timer); work(); }, delay);
    timer.unref?.();
    this.timers.add(timer);
  }

  private finish(session: Session) {
    session.manual = undefined;
    this.later(keepFinishedMs, () => { this.sessions.delete(session.id); });
  }

  private stop(session: Session) {
    if (session.state !== "waiting" || session.saving) return;
    session.state = "cancelled";
    session.controller.abort(new Error("Login cancelled"));
    session.manual?.reject(new Error("Login cancelled"));
    this.finish(session);
  }

  async start(owner: string, providerId: string, change: ConnectionChange = {}): Promise<SignInView> {
    if (!accountLogin(providerId)) throw new HTTPError(404, "That provider has no account sign-in");
    const providers = this.deps.providers, target = providers.checkSignIn(providerId, change);
    for (const other of this.sessions.values()) if (other.provider === providerId) this.stop(other);
    const session: Session = { id: crypto.randomUUID(), owner, provider: providerId, state: "waiting", authUrl: null, opened: false,
      connectionId: target?.id, replaces: providers.hasKey(target ? slotOf(target) : providerId) ? "key" : null, controller: new AbortController(), ready: () => {} };
    const ready = new Promise<void>(resolve => { session.ready = resolve; });
    this.sessions.set(session.id, session);
    const deviceID = await (this.deviceIDPromise ??= this.deps.deviceID());
    const interaction: AuthInteraction = {
      signal: session.controller.signal,
      notify: (event: AuthEvent) => {
        if (event.type === "device_code") {
          // Decision 0091: the person types this code at GitHub on the device in hand, so the Host opens nothing.
          if (session.device) return;
          session.device = { code: event.userCode, uri: gitHubPage(event.verificationUri), expiresAt: Date.now() + (event.expiresInSeconds ?? 900) * 1000 };
          void tick().then(() => session.ready());
          return;
        }
        if (event.type !== "auth_url" || session.authUrl) return;
        session.authUrl = event.url;
        const attempt = this.deps.openURL(event.url).then(() => true, error => {
          this.deps.logs.warning("sign-in", `could not open the sign-in page: ${error instanceof Error ? error.message : String(error)}`);
          return false;
        });
        void Promise.race([attempt, new Promise<boolean>(resolve => setTimeout(() => resolve(true), openWaitMs).unref?.())])
          .then(opened => { session.opened = opened; return tick(); }).then(() => session.ready());
      },
      prompt: (prompt: AuthPrompt) => prompt.type === "manual_code"
        ? new Promise<string>((resolve, reject) => {
          session.manual = { resolve, reject };
          const abandon = () => { if (session.manual?.resolve === resolve) session.manual = undefined; reject(new Error("Prompt cancelled")); };
          prompt.signal?.addEventListener("abort", abandon, { once: true });
          session.controller.signal.addEventListener("abort", abandon, { once: true });
        })
        : prompt.type === "text" && providerId === copilotProviderID ? Promise.resolve("")
        : Promise.reject(new Error("This sign-in asked for something the Host cannot answer")),
    };
    providers.signInModels(providerId).login(providerId, "oauth", interaction, { agentName: "OpenOx", getDeviceId: () => deviceID }).then(async credential => {
      await this.checkModels(providerId, credential);
      if (!providers.connections || session.state !== "waiting") return;
      session.saving = true;
      session.connectionId = await providers.saveSignIn(providerId, credential, change, session.controller.signal);
    }).then(async () => {
      if (session.state !== "waiting") return;
      await this.deps.changed().catch(() => this.deps.logs.warning("sign-in", "Could not save the default model"));
      session.state = "signedIn";
      this.finish(session);
      this.deps.logs.info("sign-in", `signed in provider=${providerId}`);
    }, error => {
      if (session.controller.signal.aborted || session.state === "cancelled") session.state = "cancelled";
      else {
        const failure = classify(error, providerId);
        session.state = "failed"; session.code = failure.code; session.reason = failure.reason;
        this.deps.logs.warning("sign-in", `failed provider=${providerId} code=${failure.code}`);
      }
      this.finish(session);
    }).finally(() => { void tick().then(() => session.ready()); });
    await ready;
    return this.view(session);
  }

  get(owner: string, id: string) { return this.view(this.lookup(owner, id)); }

  /** Decision 0091: a GitHub account that signs in but has no Copilot model turned on has nothing to use, so nothing is kept. */
  private async checkModels(providerId: string, credential: Credential) {
    if (providerId !== copilotProviderID) return;
    const offered = credential.type === "oauth" ? credential.availableModelIds : undefined;
    if (!Array.isArray(offered) || offered.length) return;
    if (!this.deps.providers.connections) await this.deps.providers.removeAccount(providerId);
    throw new Refused("noModels", "This GitHub account has no Copilot models turned on. If a company or school manages the plan, ask its owner to turn some on.");
  }

  code(owner: string, id: string, value: string) {
    const session = this.lookup(owner, id);
    if (session.state !== "waiting" || !session.manual) throw new HTTPError(409, "That sign-in isn't waiting for an address");
    const text = value.trim();
    if (!text || text.length > 4_096) throw new HTTPError(400, "Paste the address the sign-in page ended on");
    session.manual.resolve(text);
    session.manual = undefined;
    return this.view(session);
  }

  cancel(owner: string, id: string) {
    const session = this.lookup(owner, id);
    this.stop(session);
    return this.view(session);
  }

  /** Removes the account from this Host at once; ChatGPT is also asked to end the sign-in, once now and twice more in the background. */
  async signOut(providerId: string, connectionId?: unknown): Promise<Revocation> {
    if (!accountLogin(providerId)) throw new HTTPError(404, "That provider has no account sign-in");
    const target = this.deps.providers.connections?.require(providerId, connectionId);
    const credential = await this.deps.providers.accountCredential(target ? slotOf(target) : providerId);
    if (!credential) throw new HTTPError(404, "No account is signed in for that provider");
    await this.deps.providers.removeAccount(providerId, target?.id ?? connectionId);
    this.deps.logs.info("sign-in", `signed out provider=${providerId}`);
    await this.deps.changed();
    if (providerId !== "openai") return "notOffered";
    const attempt = async (n: number) => {
      const done = await revokeChatGPT(credential).catch(() => false);
      if (done) return this.deps.logs.info("sign-in", `ChatGPT sign-in ended at OpenAI attempt=${n}`);
      if (n >= 3) return this.deps.logs.warning("sign-in", "ChatGPT sign-in could not be ended at OpenAI after three tries");
      this.later(n * retryMs(), () => { void attempt(n + 1); });
    };
    const first = await revokeChatGPT(credential).catch(() => false);
    if (first) { this.deps.logs.info("sign-in", "ChatGPT sign-in ended at OpenAI attempt=1"); return "confirmed"; }
    this.later(retryMs(), () => { void attempt(2); });
    return "pending";
  }

  close() {
    for (const session of this.sessions.values()) this.stop(session);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { HTTPError } from "./http";
import type { Logger } from "./logs";
import { accountLogins, type Providers } from "./providers";

export type SignInState = "waiting" | "signedIn" | "failed" | "cancelled";
export interface SignInView {
  session: string; provider: string; state: SignInState; authUrl: string | null; opened: boolean; needsCode: boolean; replaces: "key" | null;
  /** Why it failed, for the page to word: noPlanUsage, declined, portInUse, timeout or failed. */
  code?: string; reason?: string;
}
export type Revocation = "confirmed" | "pending" | "notOffered";

export interface SignInDeps {
  providers: Providers; logs: Logger;
  openURL(url: string): Promise<void>; deviceID(): Promise<string>; changed(): void;
}

interface Session {
  id: string; owner: string; provider: string; state: SignInState; authUrl: string | null; opened: boolean; replaces: "key" | null; code?: string; reason?: string;
  controller: AbortController; manual?: { resolve(value: string): void; reject(error: Error): void }; ready(): void;
}

const openAIConfiguration = "https://auth.openai.com/.well-known/openid-configuration";
const keepFinishedMs = 120_000;
const openWaitMs = 2_000;
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const retryMs = () => Math.max(1, Number(process.env.OPENOX_SIGNIN_RETRY_MS ?? 2_000) || 2_000);
const scrub = (message: string) => message.replace(/[A-Za-z0-9_.\-]{40,}/g, "…");

function classify(error: unknown): { code: string; reason: string } {
  const message = scrub(error instanceof Error ? error.message : String(error));
  if (/did not include chatgpt\.tokens\.use\.direct/i.test(message)) return { code: "noPlanUsage", reason: "This ChatGPT account has no plan usage to share. Plus or Pro is needed." };
  if (/access_denied/i.test(message)) return { code: "declined", reason: "Sign-in was cancelled. Nothing was saved." };
  if (/port \d+ is in use|EADDRINUSE/i.test(message)) return { code: "portInUse", reason: "Another sign-in is open on this computer (port 1455). Finish or cancel it, then try again." };
  if (/timed out|timeout/i.test(message)) return { code: "timeout", reason: "Sign-in took too long. Try again." };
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
      needsCode: session.state === "waiting" && !!session.manual, replaces: session.replaces,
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
    if (session.state !== "waiting") return;
    session.state = "cancelled";
    session.controller.abort(new Error("Login cancelled"));
    session.manual?.reject(new Error("Login cancelled"));
    this.finish(session);
  }

  async start(owner: string, providerId: string): Promise<SignInView> {
    if (!accountLogins.has(providerId)) throw new HTTPError(404, "That provider has no account sign-in");
    for (const other of this.sessions.values()) if (other.provider === providerId) this.stop(other);
    const session: Session = { id: crypto.randomUUID(), owner, provider: providerId, state: "waiting", authUrl: null, opened: false,
      replaces: this.deps.providers.hasKey(providerId) ? "key" : null, controller: new AbortController(), ready: () => {} };
    const ready = new Promise<void>(resolve => { session.ready = resolve; });
    this.sessions.set(session.id, session);
    const deviceID = await (this.deviceIDPromise ??= this.deps.deviceID());
    const interaction: AuthInteraction = {
      signal: session.controller.signal,
      notify: (event: AuthEvent) => {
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
        : Promise.reject(new Error("This sign-in asked for something the Host cannot answer")),
    };
    this.deps.providers.models.login(providerId, "oauth", interaction, { agentName: "OpenOx", getDeviceId: () => deviceID }).then(() => {
      if (session.state !== "waiting") return;
      session.state = "signedIn";
      this.finish(session);
      this.deps.logs.info("sign-in", `signed in provider=${providerId}`);
      this.deps.changed();
    }, error => {
      if (session.controller.signal.aborted || session.state === "cancelled") session.state = "cancelled";
      else {
        const failure = classify(error);
        session.state = "failed"; session.code = failure.code; session.reason = failure.reason;
        this.deps.logs.warning("sign-in", `failed provider=${providerId} code=${failure.code}`);
      }
      this.finish(session);
    }).finally(() => { void tick().then(() => session.ready()); });
    await ready;
    return this.view(session);
  }

  get(owner: string, id: string) { return this.view(this.lookup(owner, id)); }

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
  async signOut(providerId: string): Promise<Revocation> {
    const credential = await this.deps.providers.accountCredential(providerId);
    if (!credential) throw new HTTPError(404, "No account is signed in for that provider");
    await this.deps.providers.removeAccount(providerId);
    this.deps.logs.info("sign-in", `signed out provider=${providerId}`);
    this.deps.changed();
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

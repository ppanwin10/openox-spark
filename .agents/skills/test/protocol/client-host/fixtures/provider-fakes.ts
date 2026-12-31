import { createHash } from "node:crypto";

/** Decisions 0087 and 0089: fake provider endpoints for the sign-in tests. Nothing here reaches a real provider: the stubbed `fetch` refuses any host it was not told about. */
export type Hit = { method: string; url: string; headers: Headers; body: string; signal: AbortSignal };
export type Handler = (hit: Hit) => Response | Promise<Response>;

export const native = globalThis.fetch;
export function silentSpeech() {
  const samples = Buffer.alloc(48_000), header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(36 + samples.length, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8_000, 24); header.writeUInt32LE(16_000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}
export const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
/** What an OpenAI-compatible server reports in the usage chunk of a stream (decision 0090: only this is counted). */
export type Reported = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } };
export const usageChunk = (usage: Reported) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [], usage })}\n\n`;
export const completions = (text: string, usage?: Reported) => new Response(chunk({ role: "assistant", content: text }) + chunk({}, "stop") + (usage ? usageChunk(usage) : "") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } });
export const responses = (text: string) => {
  const message = (status: string) => ({ type: "message", id: "msg_1", status, role: "assistant", content: status === "completed" ? [{ type: "output_text", text, annotations: [] }] : [] });
  const events = [
    { type: "response.created", response: { id: "resp_1", object: "response", status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: message("in_progress") },
    { type: "response.content_part.added", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
    { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_text.done", item_id: "msg_1", output_index: 0, content_index: 0, text },
    { type: "response.content_part.done", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text, annotations: [] } },
    { type: "response.output_item.done", output_index: 0, item: message("completed") },
    { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: [message("completed")],
      usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};
export const form = (body: string) => Object.fromEntries(new URLSearchParams(body));
export const challenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export const openrouter = { auth: "https://openrouter.ai/auth", keys: "https://openrouter.ai/api/v1/auth/keys", chat: "https://openrouter.ai/api/v1/chat/completions", key: "sk-or-v1-FIXTURE-KEY" };
export const openai = { authorize: "https://auth.openai.com/api/accounts/authorize", token: "https://auth.openai.com/api/accounts/oauth/token",
  configuration: "https://auth.openai.com/.well-known/openid-configuration", revoke: "https://auth.openai.com/oauth/revoke", responses: "https://api.openai.com/v1/responses" };
export const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const tokens = (access: string, refresh: string, expiresIn = 3600, granted = scope) => Response.json({ access_token: access, refresh_token: refresh, id_token: "id.token.fixture", scope: granted, expires_in: expiresIn, token_type: "Bearer" });
export const google = "https://generativelanguage.googleapis.com/v1beta/models";

/** Decision 0091: GitHub's device flow and Copilot's token, model and chat endpoints. */
export const github = { device: "https://github.com/login/device/code", token: "https://github.com/login/oauth/access_token", page: "https://github.com/login/device",
  copilot: "https://api.github.com/copilot_internal/v2/token", api: "https://api.individual.githubcopilot.com", clientId: "Iv1.b507a08c87ecfe98",
  userCode: "ABCD-1234", deviceCode: "DEVICE-CODE-SECRET-1", accessToken: "gho_FIXTURE-GITHUB-TOKEN-1" };
export const deviceCode = (more: object = {}) => Response.json({ device_code: github.deviceCode, user_code: github.userCode, verification_uri: github.page, interval: 1, expires_in: 900, ...more });
export const granted = () => Response.json({ access_token: github.accessToken, token_type: "bearer", scope: "read:user" });
export const pending = () => Response.json({ error: "authorization_pending" });
/** The Copilot token as GitHub issues it: `proxy-ep` names the account's endpoint, and `n` tells two tokens apart. */
export const copilotAccess = (n = 1) => `tid=fixture;exp=0;proxy-ep=proxy.individual.githubcopilot.com;copilot-token-${n}`;
/** A short `lifetime` (the Host refreshes five minutes early) makes the token count as expired at once. */
export const copilotToken = (n = 1, lifetime = 1800) => Response.json({ token: copilotAccess(n), expires_at: Math.floor(Date.now() / 1000) + lifetime });
export const copilotModels = (...entries: (string | { id: string; picker?: boolean; policy?: string })[]) => Response.json({ data: entries.map(entry => {
  const { id, picker = true, policy = "enabled" } = typeof entry === "string" ? { id: entry } : entry;
  return { id, model_picker_enabled: picker, policy: { state: policy }, capabilities: { supports: { tool_calls: true } } };
}) });

/** Replaces `fetch`: loopback goes through, the media service is down, and every other host needs a handler (an unplanned one throws). */
export function fakeProviders() {
  const handlers = new Map<string, Handler>(), hits: Hit[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input instanceof Request ? input.clone() : String(input instanceof URL ? input.href : input), init);
    const url = new URL(request.url);
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    const hit: Hit = { method: request.method, url: url.href, headers: request.headers, body: await request.text(), signal: request.signal };
    hits.push(hit);
    const handler = handlers.get(`${url.origin}${url.pathname}`);
    if (!handler) throw new Error(`Unplanned test request: ${url.origin}${url.pathname}`);
    return handler(hit);
  }, { preconnect: native.preconnect });
  return { handlers, hits, on: (url: string, handler: Handler) => { handlers.set(url, handler); }, restore: () => { globalThis.fetch = native; } };
}

/** Plays the person's browser: the sign-in page's final redirect back to the Host's loopback callback. */
export function browse(link: string, more: Record<string, string> = {}) {
  const page = new URL(link);
  if (page.hostname === "openrouter.ai") return native(`${page.searchParams.get("callback_url")}?${new URLSearchParams({ code: "OR-CODE", ...more })}`);
  const query = { code: "GPT-CODE", state: page.searchParams.get("state") ?? "", client_id: "client_issued_1", ...more };
  return native(`${page.searchParams.get("redirect_uri")}?${new URLSearchParams(query)}`);
}

export const modelServer = (models: string[], reply = "Hello from this computer", port = 0) => Bun.serve({ hostname: "127.0.0.1", port, fetch(request) {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/models")) return Response.json({ object: "list", data: models.map(id => ({ id, object: "model" })) });
  if (path.endsWith("/chat/completions")) return completions(reply);
  return new Response("Not found", { status: 404 });
} });
export const probes = (servers: Record<string, string>) => Object.entries(servers).map(([name, base]) => `${name}=${base}`).join(";");

// Decision 0082: the Host core inside the iPhone app (This iPhone). The app calls oxCore.open once, then oxCore.handle for each request to /api on its own scheme.
import "./globals";
import "./bun";
import { Host, type Away, type ReadOnly } from "../../src/host";
import { handleAPI } from "../../src/api";
import { b64 } from "./native";

type Reply = (id: number, kind: "head" | "data" | "end" | "error", payload: string) => void;
let host: Host | undefined, cookie = "";
const reply = (globalThis as unknown as { __ox: { respond: Reply } }).__ox.respond;
const streams = new Map<number, ReadableStreamDefaultReader<Uint8Array>>();

(globalThis as unknown as { oxCore: unknown }).oxCore = {
  /** Opens the Host on the app's data folder. `token` is This iPhone's device token from the Keychain ("" the first time); a new one is returned to keep.
   * `readOnly` (decision 0083, part 2b): This iPhone put away, as JSON, set before any request. `away` (decision 0085): on an away space's core, the
   * computer it stands in for, as JSON. */
  async open(data: string, hostID: string, version: string, token: string, readOnly?: string, away?: string) {
    const started = performance.now();
    host = await Host.open({ data, hostID, version, quiet: true });
    if (readOnly) host.setReadOnly(JSON.parse(readOnly) as ReadOnly);
    if (away) host.setAway(JSON.parse(away) as Away);
    const opened = performance.now();
    const { grant } = host.devices.createWorkspaceGrant();
    const session = await host.devices.openWorkspace(grant, token || undefined as never, process.env.OX_PHONE_NAME || "This iPhone");
    cookie = `${host.browserCookieName}=${session.token ?? token}`;
    return JSON.stringify({ openMs: Math.round(opened - started), device: session.device.id, token: session.token ?? null, contentPhase: (host as unknown as { contentPhase: string }).contentPhase });
  },
  handle(id: number, method: string, url: string, headersJSON: string, body: string) {
    void (async () => {
      try {
        if (!host) throw new Error("The phone core isn't open");
        const headers = new Headers(JSON.parse(headersJSON) as [string, string][]);
        // The page and the core are the same device: its token goes with every request, and the Host header is the scheme's, as a server would see it.
        headers.set("cookie", [headers.get("cookie"), cookie].filter(Boolean).join("; "));
        if (!headers.has("host")) headers.set("host", new URL(url).host);
        const request = new Request(url, { method, headers, body: method === "GET" || method === "HEAD" || !body ? undefined : b64.decode(body) });
        const response = await handleAPI(host, request, new URL(url));
        reply(id, "head", JSON.stringify({ status: response.status, headers: [...response.headers] }));
        const reader = response.body?.getReader();
        if (!reader) { reply(id, "end", ""); return; }
        streams.set(id, reader);
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          reply(id, "data", b64.encode(typeof value === "string" ? new TextEncoder().encode(value) : value));
        }
        streams.delete(id);
        reply(id, "end", "");
      } catch (error) {
        streams.delete(id);
        reply(id, "error", error instanceof Error ? error.message : String(error));
      }
    })();
  },
  /** Decision 0083 (part 2b): This iPhone put away, as JSON, or "" when it's in use. Only the app calls this; the page's requests go through `handle`. */
  readOnly(value: string) { host?.setReadOnly(value ? JSON.parse(value) as ReadOnly : null); },
  /** Decision 0085: the computer an away space's core stands in for (its name, or why it's away, changed), as JSON, or "" for none. */
  away(value: string) { host?.setAway(value ? JSON.parse(value) as Away : null); },
  cancel(id: number) { const reader = streams.get(id); streams.delete(id); void reader?.cancel().catch(() => {}); },
  async close() { await host?.close(); host = undefined; },
};

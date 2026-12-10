import type { Server } from "bun";
import type { Host } from "../host";
import { requestAddresses, requestChannels, requestToken } from "../auth";
import { relayDecision } from "./relay-list";

/** Decision 0084: what the relay channel knows: the name it answers to, the client address the tunnel reported for each connection's local port (only the tunnel's own stage ever
 * writes here), and a count of requests without credentials per client address. */
export type RelayPolicy = { hostname: string; clients: Map<number, string>; unauthenticated: Map<string, number[]>; unauthenticatedPerMinute: number;
  pairing: { last: number; byAddress: Map<string, number[]>; intervalMs: number } };

const unauthenticatedWindow = 60_000;
const pairingWindow = 10 * 60_000, pairingPerAddress = 5;
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const refuse = (status: number, error: string, extra: Record<string, string> = {}) => new Response(JSON.stringify({ error }), { status, headers: { ...headers, ...extra } });
export const unusableClient = (address: string) => /^(127\.|0\.0\.0\.0$)/.test(address) || address === "::1" || address === "0:0:0:0:0:0:0:1" || address === "0:0:0:0:0:0:0:0" || address.startsWith("0:0:0:0:0:ffff:7f");

export function relayPolicy(hostname: string, unauthenticatedPerMinute = 30, pairingIntervalMs = 1_000): RelayPolicy {
  return { hostname: hostname.toLowerCase(), clients: new Map(), unauthenticated: new Map(), unauthenticatedPerMinute, pairing: { last: 0, byAddress: new Map(), intervalMs: pairingIntervalMs } };
}

function limited(policy: RelayPolicy, address: string, now = Date.now()) {
  const recent = (policy.unauthenticated.get(address) ?? []).filter(at => now - at < unauthenticatedWindow);
  recent.push(now);
  policy.unauthenticated.set(address, recent);
  if (policy.unauthenticated.size > 10_000) for (const [key, times] of policy.unauthenticated) if (!times.some(at => now - at < unauthenticatedWindow)) policy.unauthenticated.delete(key);
  return recent.length > policy.unauthenticatedPerMinute;
}

/** Hardening H1, H2, H3, H6 and H14 for a request that arrived through the tunnel: it must have come from the tunnel's own stage, be for exactly this name, be on the relay list, and
 * a change must come from this name's own page or from a client that carries a token. Returns the refusal, or nothing when the request may go on. */
export async function admitRelay(host: Host, policy: RelayPolicy, request: Request, server: Server<any>): Promise<Response | undefined> {
  const port = server.requestIP(request)?.port, client = port === undefined ? undefined : policy.clients.get(port);
  if (!client) { host.logs.warning("relay", "a request reached the relay listener without the tunnel"); return refuse(403, "not_via_relay"); }
  requestChannels.set(request, { hostname: policy.hostname, client });
  requestAddresses.set(request, client);
  const named = request.headers.get("host")?.toLowerCase();
  if (named !== policy.hostname && named !== `${policy.hostname}:443`) return refuse(421, "misdirected_request");
  const url = new URL(request.url), method = request.method.toUpperCase();
  const decision = relayDecision(method, url.pathname, request.headers.get("upgrade")?.toLowerCase() === "websocket");
  if (decision === 404) return refuse(404, "not_found");
  if (decision === 403) return refuse(403, "not_available_remotely");
  const bearer = request.headers.get("authorization")?.startsWith("Bearer ") === true;
  if (!(await host.devices.authenticate(requestToken(request, host.browserCookieName))) && limited(policy, client)) {
    host.logs.warning("relay", `too many requests without credentials from ${client}`);
    return refuse(429, "too_many_requests", { "retry-after": "60" });
  }
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const origin = request.headers.get("origin");
    if (origin ? origin !== `https://${policy.hostname}` : !bearer) return refuse(403, origin ? "cross_origin_request_refused" : "origin_required");
  }
  // Pairing through the relay is one try a second for the whole Host and five per address while a code lasts, and a wrong try never uses the code up (the Host's own rule is separate).
  if (url.pathname === "/api/pair") {
    const now = Date.now(), tries = (policy.pairing.byAddress.get(client) ?? []).filter(at => now - at < pairingWindow);
    if (now - policy.pairing.last < policy.pairing.intervalMs || tries.length >= pairingPerAddress) {
      host.logs.warning("relay", `pairing attempts through the relay are being throttled (${client})`);
      return refuse(429, "too_many_pairing_attempts", { "retry-after": "10" });
    }
    policy.pairing.last = now;
    policy.pairing.byAddress.set(client, [...tries, now]);
    if (policy.pairing.byAddress.size > 10_000) for (const [key, times] of policy.pairing.byAddress) if (!times.some(at => now - at < pairingWindow)) policy.pairing.byAddress.delete(key);
  }
  return undefined;
}

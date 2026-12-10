import type { Server } from "bun";
import type { Host } from "../host";
import { requestAddresses, requestChannels, requestToken } from "../auth";
import { apiParts } from "../http";
import { relayDecision } from "./relay-list";

/** Decision 0084: what the relay channel knows: the name it answers to, the client address the tunnel reported for each connection's local port (only the tunnel's own stage ever
 * writes here), and what is kept of each client address that sent requests without credentials: when, and when it was last told to slow down. */
export type Slowing = { times: number[]; told: number };
export type RelayPolicy = { hostname: string; clients: Map<number, string>; unauthenticated: Map<string, Slowing>; unauthenticatedPerMinute: number; addressLimit: number; swept: number;
  pairing: { last: number; told: number; byAddress: Map<string, number[]>; intervalMs: number } };

const unauthenticatedWindow = 60_000;
const pairingWindow = 10 * 60_000, pairingPerAddress = 5;
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const refuse = (status: number, error: string, extra: Record<string, string> = {}) => new Response(JSON.stringify({ error }), { status, headers: { ...headers, ...extra } });
export const unusableClient = (address: string) => /^(127\.|0\.0\.0\.0$)/.test(address) || address === "::1" || address === "0:0:0:0:0:0:0:1" || address === "0:0:0:0:0:0:0:0" || address.startsWith("0:0:0:0:0:ffff:7f");

export function relayPolicy(hostname: string, unauthenticatedPerMinute = 30, pairingIntervalMs = 1_000, addressLimit = 20_000): RelayPolicy {
  return { hostname: hostname.toLowerCase(), clients: new Map(), unauthenticated: new Map(), unauthenticatedPerMinute, addressLimit, swept: 0, pairing: { last: 0, told: 0, byAddress: new Map(), intervalMs: pairingIntervalMs } };
}

/** Counts a request that carried no credentials. An address keeps at most the limit and one more time, so a flood from one address costs no more than a single request does, and only
 * `addressLimit` addresses are kept, the oldest going first, so a flood of addresses cannot grow the Host. `first` is the one refusal a minute that is worth a log line. */
function slowed(policy: RelayPolicy, address: string, now = Date.now()) {
  if (now - policy.swept >= unauthenticatedWindow) {
    policy.swept = now;
    for (const [key, entry] of policy.unauthenticated) if (!entry.times.some(at => now - at < unauthenticatedWindow)) policy.unauthenticated.delete(key);
  }
  let entry = policy.unauthenticated.get(address);
  if (!entry) {
    if (policy.unauthenticated.size >= policy.addressLimit) policy.unauthenticated.delete(policy.unauthenticated.keys().next().value!);
    entry = { times: [], told: 0 };
    policy.unauthenticated.set(address, entry);
  }
  entry.times = entry.times.filter(at => now - at < unauthenticatedWindow);
  if (entry.times.length <= policy.unauthenticatedPerMinute) entry.times.push(now);
  const refused = entry.times.length > policy.unauthenticatedPerMinute, first = refused && now - entry.told >= unauthenticatedWindow;
  if (first) entry.told = now;
  return { refused, first };
}

/** Hardening H1, H2, H3, H6 and H14 for a request that arrived through the tunnel: it must have come from the tunnel's own stage, be for exactly this name, be on the relay list, and
 * a change must come from this name's own page or from a client that carries a token. Returns the refusal, or nothing when the request may go on. */
export async function admitRelay(host: Host, policy: RelayPolicy, request: Request, server: Server<any>): Promise<Response | undefined> {
  // Anything unexpected in the decision refuses the request, and says nothing of why.
  try { return await admit(host, policy, request, server); }
  catch (error) {
    host.logs.error("relay", `a request was refused because admission failed: ${error instanceof Error ? error.message : String(error)}`);
    return refuse(500, "internal_error");
  }
}

async function admit(host: Host, policy: RelayPolicy, request: Request, server: Server<any>): Promise<Response | undefined> {
  // The mapping is the tunnel stage's own: it connects from this computer's loopback address, so a peer at any other address cannot borrow a client's port number.
  const peer = server.requestIP(request), client = peer?.address === "127.0.0.1" && peer.port !== undefined ? policy.clients.get(peer.port) : undefined;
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
  if (!(await host.devices.authenticate(requestToken(request, host.browserCookieName)))) {
    const { refused, first } = slowed(policy, client);
    if (refused) {
      if (first) host.logs.warning("relay", `too many requests without credentials from ${client}`);
      return refuse(429, "too_many_requests", { "retry-after": "60" });
    }
  }
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const origin = request.headers.get("origin");
    if (origin ? origin !== `https://${policy.hostname}` : !bearer) return refuse(403, origin ? "cross_origin_request_refused" : "origin_required");
  }
  // Pairing through the relay is one try a second for the whole Host and five per address while a code lasts, and a wrong try never uses the code up (the Host's own rule is separate).
  // The group is the one the Host dispatches on, so no way of writing the path escapes the count.
  if (url.pathname.startsWith("/api/") && apiParts(url.pathname)[0] === "pair") {
    const now = Date.now(), tries = (policy.pairing.byAddress.get(client) ?? []).filter(at => now - at < pairingWindow);
    if (now - policy.pairing.last < policy.pairing.intervalMs || tries.length >= pairingPerAddress) {
      if (now - policy.pairing.told >= policy.pairing.intervalMs) { policy.pairing.told = now; host.logs.warning("relay", `pairing attempts through the relay are being throttled (${client})`); }
      return refuse(429, "too_many_pairing_attempts", { "retry-after": "10" });
    }
    policy.pairing.last = now;
    policy.pairing.byAddress.set(client, [...tries, now]);
    if (policy.pairing.byAddress.size > 10_000) for (const [key, times] of policy.pairing.byAddress) if (!times.some(at => now - at < pairingWindow)) policy.pairing.byAddress.delete(key);
  }
  return undefined;
}

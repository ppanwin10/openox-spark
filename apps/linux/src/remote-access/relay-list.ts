/** Decision 0084, hardening H1: what the relay channel serves. One file, default deny: a route or method that is not here answers 404 on the relay, as if it did not exist,
 * until it is added in the same change. Refused groups answer 403 so that a page can say it is not available from here. */
import { remoteAccessPairingEnabled, remoteAccessScreenEnabled } from "../config";
import { apiParts } from "../http";
const any = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** The API groups the pilot serves: chat and the workspace. */
export const relayRoutes: Readonly<Record<string, readonly string[]>> = {
  session: ["GET"], health: ["GET"], events: ["GET"], presence: ["PUT"], logout: ["POST"], push: ["GET", "POST", "DELETE"], "remote-access": ["GET"],
  // Decision 0105: a device's copy catches up by what changed, and what it changed without the Host goes back to it (step 3, 3a: POST /api/changes/apply).
  changes: ["GET", "POST"],
  conversations: any, files: any, canvas: any, search: any, media: any, "product-image": ["GET"], "voice-input": any, "web-search": any, identity: any, approvals: any, notifications: any,
  todos: any, goals: any, spaces: any, feed: any, ideas: any, library: any, review: any, skills: any, pages: any, shopping: any, schedules: any, watches: any, routines: any, settings: any,
  // The person's devices and rules can be read from anywhere but only changed at the computer; so is the hour after which a request pauses (decision 0100).
  devices: ["GET"], permissions: ["GET"], "run-limit": ["GET"],
};

/** Groups that need the computer, give the Host new reach or hold credentials: not served in the pilot, and said so. */
export const relayRefused: ReadonlySet<string> = new Set([
  "computer", "talk", "passwords", "secrets", "browser-data", "browser-extensions", "repositories", "folders", "services", "service-imports", "connectors", "data-controls", "combine", "phone",
  // Pairing a new device through the relay waits for a long single-use link code; the typed code is not safe to offer on the internet.
  "pair",
]);

export type Decision = "allow" | 403 | 404;

/** Decision 0119: the functions of a page's call that add, change or remove a service. The services are not served through the relay (they give the Host new reach), and a page's call of these is the same thing by another route, so it is refused there too. */
export const relayRefusedPageFunctions: ReadonlySet<string> = new Set(["ox.service.create", "ox.service.update", "ox.service.delete"]);

/** What the relay does with a request: serve it, say it is not available from here (403), or know nothing of it (404). */
export function relayDecision(method: string, pathname: string, upgrade: boolean): Decision {
  if (upgrade || pathname === "/rpc" || pathname.startsWith("/oauth/")) return 404;
  if (!pathname.startsWith("/api/")) return method === "GET" || method === "HEAD" ? "allow" : 404;
  let parts: string[];
  try { parts = apiParts(pathname); } catch { return 404; }
  const group = parts[0] ?? "";
  // The Mac app's bridge is for this computer's own loopback, by whatever spelling.
  if (group === "computer" && parts[1] === "bridge") return 404;
  // Decision 0103: what a command printed is shown at home (and at the computer), not through the relay, although the chat itself is. Decision 0113: so is what a review card kept (its commits, files and diffs). Decision 0115: and what Keep on main names (a plan lists the commits). The pictures of a page are the
  // person's own files, which the relay already serves, so they are not refused.
  if (group === "conversations" && (parts[2] === "commands" || parts[2] === "changes" || parts[2] === "review" && (parts[4] === "changes" || parts[4] === "keep"))) return 403;
  // Own properties only: a group named constructor or __proto__ is not a group.
  const methods = Object.hasOwn(relayRoutes, group) ? relayRoutes[group] : undefined;
  if (methods) return methods.includes(method === "HEAD" ? "GET" : method) ? "allow" : 403;
  if (group === "computer" && remoteAccessScreenEnabled()) return "allow";
  if (group === "pair") return method === "POST" && remoteAccessPairingEnabled() ? "allow" : 403;
  return relayRefused.has(group) ? 403 : 404;
}

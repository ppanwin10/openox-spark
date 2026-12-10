import { rm, stat } from "node:fs/promises";
import { readJSON, writeJSON, type HostPaths } from "./config";

export type DeviceKind = "browser" | "cli" | "local";
/** Decision 0042: the Host machine's own entry has a fixed id; its browsers are sessions under it, never separate devices. */
export const localDeviceID = "local-host";
interface LocalSession { hash: string; createdAt: string }
interface Device { id: string; name: string; kind: DeviceKind; tokenHash: string; createdAt: string; lastSeenAt: string | null; sessions?: LocalSession[] }
interface Pairing { hash: string; expiresAt: string; failures: number; id?: string }
/** What became of a pairing code a device asked about: still waiting, used (by the device, unless revoked since), expired or replaced. */
export type PairingStatus = { state: "waiting" | "expired" | "replaced" } | { state: "used"; device: Pick<DeviceInfo, "id" | "name" | "kind"> | null };
export type DeviceInfo = Omit<Device, "tokenHash" | "sessions">;
export class AuthError extends Error {}

export const cookieName = "ox_device";
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const pairingAttempts = 5;
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const information = ({ tokenHash: _, sessions: __, ...device }: Device): DeviceInfo => device;
const deviceName = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 80) || "Unnamed device";

export class Devices {
  private paths: HostPaths;
  private devices: Device[] = [];
  private seen = new Map<string, string>();
  private modified = -1;
  private checked = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private workspaceGrants = new Map<string, number>();
  // The codes this Host process issued, newest last, and the device that used each one.
  private issued = new Map<string, { deviceID?: string }>();

  private constructor(paths: HostPaths) { this.paths = paths; }

  static async open(paths: HostPaths) {
    const devices = new Devices(paths);
    await devices.reload(true);
    return devices;
  }

  private serialize<T>(body: () => Promise<T>) {
    const next = this.tail.then(body);
    this.tail = next.catch(() => {});
    return next;
  }

  private async reload(force = false, throttle = true) {
    if (!force && throttle && Date.now() - this.checked < 1_000) return;
    this.checked = Date.now();
    const modified = await stat(this.paths.devices).then(info => info.mtimeMs, () => 0);
    if (!force && modified === this.modified) return;
    this.modified = modified;
    this.devices = (await readJSON<{ devices: Device[] }>(this.paths.devices, { devices: [] })).devices;
  }

  private async save() {
    this.devices = this.devices.map(device => ({ ...device, lastSeenAt: this.seen.get(device.id) ?? device.lastSeenAt }));
    await writeJSON(this.paths.devices, { devices: this.devices });
    this.modified = await stat(this.paths.devices).then(info => info.mtimeMs, () => 0);
  }

  async changed() {
    const before = this.modified;
    await this.reload(false, false);
    return this.modified !== before;
  }

  async list() {
    await this.reload(true);
    return this.devices.map(device => information({ ...device, lastSeenAt: this.seen.get(device.id) ?? device.lastSeenAt }));
  }

  async authenticate(token: string | undefined) {
    if (!token?.startsWith("oxd_") || token.length > 200) return undefined;
    await this.reload();
    const hash = digest(token);
    const match = (item: Device) => item.tokenHash === hash || !!item.sessions?.some(session => session.hash === hash);
    let device = this.devices.find(match);
    if (!device) {
      await this.reload(false, false);
      device = this.devices.find(match);
    }
    if (!device) return undefined;
    const lastSeenAt = new Date().toISOString();
    this.seen.set(device.id, lastSeenAt);
    return information({ ...device, lastSeenAt });
  }

  createPairingCode(ttlMs = 10 * 60_000) {
    return this.serialize(async () => {
      const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte % alphabet.length]).join("");
      const expiresAt = new Date(Date.now() + ttlMs).toISOString(), id = crypto.randomUUID();
      await writeJSON(this.paths.pairing, { hash: digest(code), expiresAt, failures: 0, id } satisfies Pairing);
      this.issued.set(id, {});
      for (const old of this.issued.keys()) if (this.issued.size > 32) this.issued.delete(old);
      return { id, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
    });
  }

  createWorkspaceGrant(ttlMs = 60_000) {
    const now = Date.now();
    for (const [hash, expires] of this.workspaceGrants) if (expires <= now) this.workspaceGrants.delete(hash);
    if (this.workspaceGrants.size >= 16) throw new AuthError("Too many pending workspace opens. Wait a minute and reopen from the Host console.");
    const grant = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    const expires = now + Math.min(ttlMs, 60_000);
    this.workspaceGrants.set(digest(grant), expires);
    return { grant, expiresAt: new Date(expires).toISOString() };
  }

  clearWorkspaceGrants() { this.workspaceGrants.clear(); }

  openWorkspace(grant: unknown, token: string | undefined, name: string) {
    return this.serialize(async () => {
      if (typeof grant !== "string" || !/^[a-f0-9]{64}$/.test(grant)) throw new AuthError("Open the workspace again from the Host console.");
      const hash = digest(grant), expires = this.workspaceGrants.get(hash);
      if (!expires || expires <= Date.now()) throw new AuthError("Local workspace authorization expired or was already used. Reopen from the Host console.");
      this.workspaceGrants.delete(hash);
      const current = await this.authenticate(token);
      if (current) return { device: current, token: null };
      return this.devices.some(device => device.id === localDeviceID) ? this.addLocalSessionLocked() : this.addLocked(name, "browser");
    });
  }

  /** Creates the Host machine's fixed entry once (decision 0042). */
  ensureLocal(name: string) {
    return this.serialize(async () => {
      await this.reload(true);
      if (this.devices.some(device => device.id === localDeviceID)) return;
      this.devices.unshift({ id: localDeviceID, name: deviceName(name), kind: "local", tokenHash: "", createdAt: new Date().toISOString(), lastSeenAt: null, sessions: [] });
      await this.save();
    });
  }

  private async addLocalSessionLocked() {
    await this.reload(true);
    const local = this.devices.find(device => device.id === localDeviceID)!;
    const token = `oxd_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
    local.sessions = [...(local.sessions ?? []), { hash: digest(token), createdAt: new Date().toISOString() }].slice(-32);
    await this.save();
    return { device: information(local), token };
  }

  /** Ends one browser's session on the Host machine, or all of them when no token is given. The entry itself stays. */
  endLocalSessions(token?: string) {
    return this.serialize(async () => {
      await this.reload(true);
      const local = this.devices.find(device => device.id === localDeviceID);
      if (!local) return false;
      const hash = token ? digest(token) : undefined;
      local.sessions = hash ? (local.sessions ?? []).filter(session => session.hash !== hash) : [];
      await this.save();
      return true;
    });
  }

  pair(code: string, name: string, kind: DeviceKind, keepCode = false) {
    return this.serialize(async () => {
      const pairing = await readJSON<Pairing | null>(this.paths.pairing, null);
      if (!pairing || Date.parse(pairing.expiresAt) < Date.now()) throw new AuthError("There is no active pairing code. Create a new code on a paired device or run openox-host pair on the Host.");
      if (digest(code.toUpperCase().replace(/[^A-Z0-9]/g, "")) !== pairing.hash) {
        // Decision 0084, H4: a wrong try through the relay never uses the code up, or anyone who can reach the name could keep the owner from pairing; it is throttled before it gets here.
        if (keepCode) throw new AuthError("That pairing code is not correct.");
        const failures = pairing.failures + 1;
        if (failures >= pairingAttempts) await rm(this.paths.pairing, { force: true });
        else await writeJSON(this.paths.pairing, { ...pairing, failures });
        throw new AuthError(failures >= pairingAttempts ? "Too many incorrect codes. Create a new pairing code." : "That pairing code is not correct.");
      }
      await rm(this.paths.pairing, { force: true });
      const added = await this.addLocked(name, kind);
      if (pairing.id) this.issued.set(pairing.id, { deviceID: added.device.id });
      return added;
    });
  }

  /** The state of a code this Host issued; null for a code it doesn't know (another process made it, or the Host restarted since it was used). */
  pairingStatus(id: string) {
    return this.serialize(async (): Promise<PairingStatus | null> => {
      const issued = this.issued.get(id);
      if (issued?.deviceID) {
        await this.reload(true);
        const device = this.devices.find(item => item.id === issued.deviceID);
        return { state: "used", device: device ? { id: device.id, name: device.name, kind: device.kind } : null };
      }
      const pairing = await readJSON<Pairing | null>(this.paths.pairing, null);
      if (pairing?.id === id) return { state: Date.parse(pairing.expiresAt) <= Date.now() ? "expired" : "waiting" };
      return issued ? { state: "replaced" } : null;
    });
  }

  add(name: string, kind: DeviceKind) { return this.serialize(() => this.addLocked(name, kind)); }

  private async addLocked(name: string, kind: DeviceKind) {
    await this.reload(true);
    const token = `oxd_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
    const device: Device = { id: crypto.randomUUID(), name: deviceName(name), kind, tokenHash: digest(token), createdAt: new Date().toISOString(), lastSeenAt: null };
    this.devices.push(device);
    await this.save();
    return { device: information(device), token };
  }

  revoke(id: string) {
    return this.serialize(async () => {
      await this.reload(true);
      if (id === localDeviceID) return false;
      const remaining = this.devices.filter(device => device.id !== id);
      if (remaining.length === this.devices.length) return false;
      this.devices = remaining;
      await this.save();
      return true;
    });
  }
}

/** Decision 0084: a request that came through the relay channel, with the exact name it was addressed to and the client address the tunnel reported. The address is for limits and
 * logs only: no privilege is ever given because of it. */
export const requestChannels = new WeakMap<Request, { hostname: string; client: string }>();
const relayCookie = "__Host-ox_device";

export function requestToken(request: Request, name = cookieName) {
  const header = request.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return header.slice(7).trim();
  if (requestChannels.has(request)) name = relayCookie;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const relayed = requestChannels.get(request);
  if (relayed) return origin === `https://${relayed.hostname}`;
  const hosts = [request.headers.get("x-forwarded-host"), request.headers.get("host")].filter(Boolean);
  try { return hosts.includes(new URL(origin).host); } catch { return false; }
}

const secure = (request: Request) => requestChannels.has(request) || request.headers.get("x-forwarded-proto") === "https" || new URL(request.url).protocol === "https:";
/** Each request's connection address, recorded by the server as it arrives. */
export const requestAddresses = new WeakMap<Request, string | undefined>();
const loopbackAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** Decision 0058: a connection that doesn't carry a secret in the clear: HTTPS, or this computer's loopback, which is also how Tailscale's HTTPS
 * and an SSH tunnel reach the Host (it listens only on loopback unless configured otherwise). */
export const encryptedTransport = (request: Request, address = requestAddresses.get(request)) => secure(request) || !!address && loopbackAddresses.has(address);
export function deviceCookie(request: Request, token: string, name = cookieName) {
  return `${requestChannels.has(request) ? relayCookie : name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure(request) ? "; Secure" : ""}`;
}
export function clearedCookie(request: Request, name = cookieName) {
  return `${requestChannels.has(request) ? relayCookie : name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure(request) ? "; Secure" : ""}`;
}

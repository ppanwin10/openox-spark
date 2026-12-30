import { expect, test } from "bun:test";
import net from "node:net";
import tls from "node:tls";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions, type Hit } from "./fixtures/provider-fakes";
import { proxyHeader, relayCertificate } from "./fixtures/relay-tunnel";
import { startRelayChannel, type RelayChannel } from "../../../../../apps/linux/src/remote-access/relay-channel";
import { startRemoteAccess } from "../../../../../apps/linux/src/remote-access";
import { RelayChats } from "../../../../../apps/linux/src/remote-access/relay-chats";
import { relayDecision, relayRefused, relayRoutes } from "../../../../../apps/linux/src/remote-access/relay-list";
import { admitRelay, relayPolicy } from "../../../../../apps/linux/src/remote-access/relay-policy";

// Decision 0084 (RA-45–RA-53, RA-55, RA-64, Host): the relay channel on an isolated Host. A fixture tunnel connects to the channel's Unix socket, sends a PROXY v2 header for a
// client address, then speaks TLS to the name the Host answers to, with a certificate made for the test and trusted by that one connection alone.
const hostname = "k7q3x9m2c4v8b5n1z6ra.relay.test";
const own = `https://${hostname}`;
const alone = { browser: false, name: "relay" };
const on = { OPENOX_REMOTE_ACCESS: "1", OPENOX_COMPUTER_USE: "1" };

type Reply = { status: number; headers: Headers; body: string; json: () => any };
type Send = { method?: string; path: string; headers?: Record<string, string>; body?: string; client?: string; host?: string; split?: boolean; token?: boolean };

const parse = (raw: Buffer): Reply => {
  const split = raw.indexOf("\r\n\r\n");
  if (split < 0) throw new Error(`No HTTP reply: ${raw.toString("utf8").slice(0, 80)}`);
  const lines = raw.subarray(0, split).toString("utf8").split("\r\n"), status = Number(/^HTTP\/1\.[01] (\d+)/.exec(lines[0]!)?.[1]);
  const headers = new Headers();
  for (const line of lines.slice(1)) { const at = line.indexOf(":"); headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim()); }
  let body = raw.subarray(split + 4);
  if (headers.get("transfer-encoding")?.includes("chunked")) {
    const parts: Buffer[] = [];
    for (let rest = body; rest.length;) {
      const end = rest.indexOf("\r\n"), size = parseInt(rest.subarray(0, end).toString(), 16);
      if (!size) break;
      parts.push(rest.subarray(end + 2, end + 2 + size));
      rest = rest.subarray(end + 2 + size + 2);
    }
    body = Buffer.concat(parts);
  }
  const text = body.toString("utf8");
  return { status, headers, body: text, json: () => JSON.parse(text) };
};

type Relay = { f: Fixture; channel: RelayChannel; cert: string; token: string; send: (spec: Send) => Promise<Reply>; get: (path: string, spec?: Omit<Send, "path" | "method">) => Promise<Reply>;
  tunnel: (client: string, split?: boolean) => Promise<tls.TLSSocket> };

const certificate = (directory: string) => relayCertificate(directory, hostname);

/** What the tunnel client does: connect to the channel's socket, say who is on the other end, then speak TLS to the name, trusting only this test's certificate. */
const tunnelTo = async (socket: string, cert: string, client: string, split = false) => {
  const raw = net.connect(socket);
  await once(raw, "connect");
  const header = proxyHeader(client);
  if (split) { for (const piece of [header.subarray(0, 5), header.subarray(5, 20), header.subarray(20)]) { raw.write(piece); await Bun.sleep(30); } } else raw.write(header);
  const secure = tls.connect({ socket: raw, servername: hostname, ca: cert });
  await once(secure, "secureConnect");
  return secure;
};

const sendThrough = async (socket: string, cert: string, bearer: string | undefined, spec: Send) => {
  const secure = await tunnelTo(socket, cert, spec.client ?? "203.0.113.7", spec.split);
  const headers: Record<string, string> = { host: spec.host ?? hostname, connection: "close", ...spec.body !== undefined ? { "content-type": "application/json" } : {}, ...spec.token && bearer ? { authorization: `Bearer ${bearer}` } : {}, ...spec.headers };
  if (spec.body !== undefined) headers["content-length"] = String(Buffer.byteLength(spec.body));
  secure.write(`${spec.method ?? "GET"} ${spec.path} HTTP/1.1\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\r\n")}\r\n\r\n${spec.body ?? ""}`);
  const parts: Buffer[] = [];
  secure.on("data", piece => parts.push(piece as Buffer));
  secure.on("error", () => {});
  await once(secure, "close");
  return parse(Buffer.concat(parts));
};

async function withRelay(work: (relay: Relay) => Promise<void>, extra: Record<string, string> = {}, limit?: number, pairingIntervalMs?: number) {
  await fixture(async f => {
    const directory = await mkdtemp(join(tmpdir(), "ox-relay-"));
    const { cert, key } = await certificate(directory);
    const channel = await startRelayChannel(f.host, { directory: join(directory, "remote-access"), hostname, tls: { cert, key }, unauthenticatedPerMinute: limit, pairingIntervalMs });
    f.host.relayChannel = { hostname };
    const { token } = await f.host.devices.add("Relay reader", "cli");
    const send = (spec: Send) => sendThrough(channel.socket, cert, token, spec);
    try { await work({ f, channel, cert, token, send, get: (path, spec = {}) => send({ path, ...spec }), tunnel: (client, split) => tunnelTo(channel.socket, cert, client, split) }); }
    finally { await channel.stop(); await rm(directory, { recursive: true, force: true }); }
  }, { ...on, ...extra }, alone);
}

test("NXW-67: no native chat snapshot offer or checked write over the relay", async () => {
  await withRelay(async r => {
    const path = "/api/notifications", candidate = `${path}?conversationId=1&native=1`;
    const { nativeUpdates } = await r.f.json(candidate);
    expect(nativeUpdates?.device).toBeString();
    for (const url of [candidate, `${path}?summary=1&native=1`]) {
      const page = await r.get(url, { token: true });
      expect(page.status).toBe(200);
      expect(page.json().nativeUpdates).toBeUndefined();
    }
    const body = JSON.stringify({ nativeEdit: nativeUpdates, conversationId: 1, ids: [crypto.randomUUID()] });
    expect((await r.send({ method: "PUT", path: `${path}/read`, token: true, body })).status).toBe(403);
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_UPDATES: "1" });
}, 30_000);

test("NXW-57: native update receipts stay with the direct caller without changing ordinary relay reads", async () => {
  await withRelay(async r => {
    const notice = await r.f.host.profile.inbox.enqueue({ id: crypto.randomUUID(), tag: "update", targetUrl: "/#/schedules", urgency: "normal",
      occurredAt: new Date().toISOString(), title: { en: "Update", "zh-Hans": "更新" }, body: { en: "Available", "zh-Hans": "已就绪" } });
    const path = `/api/notifications/${notice.id}`;
    const { nativeUpdates } = await r.f.json(`${path}?native=1`);
    expect(nativeUpdates?.device).toBeString();
    const result = await r.get(path + "?native=1", { token: true });
    expect(result.status).toBe(200);
    expect(result.json().nativeUpdates).toBeUndefined();
    const body = { nativeEdit: nativeUpdates, expectedTarget: notice.targetUrl, expectedCreatedAt: notice.createdAt };
    expect((await r.send({ method: "PUT", path: `${path}/read`, token: true, body: JSON.stringify(body) })).status).toBe(403);
    expect((await r.f.host.profile.inbox.get(notice.id)).readAt).toBeNull();
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_UPDATES: "1" });
}, 30_000);

test("NXW-52: the ordinary relay settings stay available without direct native model actions", async () => {
  await withRelay(async r => {
    const path = "/api/settings";
    const { defaultModel } = await r.f.json(`${path}/providers/openrouter/key`, "PUT", { key: "fixture-model-7890" });
    const { nativeModels } = await r.f.json(`${path}?native=1`);
    expect(nativeModels?.device).toBeString();
    for (const route of [`${path}?native=1`, `${path}/usage?native=1&period=all`]) {
      const remote = await r.get(route, { token: true });
      expect(remote.status).toBe(200);
      expect(remote.json().nativeModels).toBeUndefined();
    }
    const target = `${path}/connections/${defaultModel.connectionId}`;
    const review = { nativeEdit: nativeModels, expectedAlias: "", provider: "openrouter" };
    expect((await r.send({ method: "PATCH", path: `${target}/name`, token: true, body: JSON.stringify({ ...review, alias: "Other" }) })).status).toBe(403);
    expect((await r.send({ method: "POST", path: `${target}/status`, token: true, body: JSON.stringify(review) })).status).toBe(403);
    expect(r.f.host.providers.connections?.get(defaultModel.connectionId)?.alias).toBeUndefined();
    expect(r.f.hits).toHaveLength(0);
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_USAGE: "1", OPENOX_NATIVE_MODEL_SETTINGS: "1", OPENOX_MODEL_ROUTE_PIN: "1",
    OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1" });
}, 30_000);

test("NXW-47: a direct agent portrait offer is not transferable to the relay", async () => {
  await withRelay(async r => {
    const path = "/api/identity";
    const direct = await r.f.json(path + "?native=1");
    expect(direct.nativeEdit?.device).toBeString();
    const remote = await r.get(path + "?native=1", { token: true });
    expect(remote.status).toBe(200);
    expect(remote.json()).toEqual(await r.f.json(path));
    expect((await r.get(path + "?native=1&display=1", { token: true })).json()).toEqual(await r.f.json(path));
    expect((await r.get(path + "/portrait?native=1&v=" + "0".repeat(64), { token: true })).status).toBe(403);
    const body = { name: "Not applied", expectedRevision: direct.agent.revision, nativeEdit: direct.nativeEdit };
    expect((await r.send({ method: "PATCH", path, token: true, body: JSON.stringify(body) })).status).toBe(403);
    expect((await r.f.json(path)).agent).toEqual(direct.agent);
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_AGENT_IDENTITY: "1", OPENOX_NATIVE_PORTRAIT_PREVIEW: "1" });
}, 30_000);

test("RA-45 / NXW-32a: read the entire permission list with native editing off", async () => {
  await withRelay(async r => {
    const path = "/api/permissions/@muse";
    const direct = await r.f.json(path);
    for (const route of [path, path + "?native=1"]) {
      const result = await r.get(route, { token: true });
      expect(result.status).toBe(200);
      expect(Buffer.byteLength(result.body)).toBe(Number(result.headers.get("content-length")));
      expect(result.json()).toEqual(direct);
    }
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_PERMISSION_EDITS: "0" });
}, 30_000);

test("RA-45 / NXW-32: native rule editing is not offered through the read-only relay", async () => {
  await withRelay(async r => {
    const path = "/api/permissions/@muse";
    const local = await r.f.json(path + "?native=1");
    expect(local.nativeEdit?.actions).toContain("ox.web.browser.upload");
    const remote = await r.get(path + "?native=1", { token: true });
    expect(remote.status).toBe(200);
    expect(Buffer.byteLength(remote.body)).toBe(Number(remote.headers.get("content-length")));
    expect(remote.json().nativeEdit).toBeUndefined();
    expect((await r.send({ method: "POST", path, token: true, body: "{}" })).status).toBe(403);
    expect((await r.f.json(path)).revision).toBe(local.revision);
  }, { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_PERMISSION_EDITS: "1" });
}, 30_000);

test("RA-45 through the relay only what is on its list is served; the bridge, the local-only routes and the refused groups are not, and from loopback nothing has changed", async () => {
  await withRelay(async r => {
    expect((await r.get("/api/health")).status).toBe(200);
    const page = await r.get("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect((await r.get("/api/conversations", { token: true })).status).toBe(200);
    // The Mac app's bridge is loopback-only: not there for a caller with the secret either.
    const secret = (r.f.host.computer as any).secret.toString("hex") as string;
    for (const headers of [{}, { authorization: `Bearer ${secret}` }] as Record<string, string>[]) expect((await r.get("/api/computer/bridge", { headers })).status).toBe(404);
    // Groups that need the computer, hold credentials or give the Host new reach: said to be unavailable from here.
    const talk = await r.send({ method: "POST", path: "/api/talk", token: true, body: "{}" });
    expect([talk.status, talk.json().error]).toEqual([403, "not_available_remotely"]);
    for (const group of ["computer", "talk", "passwords", "secrets", "connectors", "data-controls", "repositories", "folders", "browser-data", "pair"]) {
      const reply = await r.get(`/api/${group}`, { token: true });
      expect([group, reply.status, reply.json().error]).toEqual([group, 403, "not_available_remotely"]);
    }
    // The person's devices and rules can be read from anywhere and changed only at the computer.
    expect((await r.get("/api/devices", { token: true })).status).toBe(200);
    expect((await r.send({ method: "POST", path: "/api/devices/pairing", token: true, body: "{}" })).status).toBe(403);
    expect((await r.send({ method: "PUT", path: "/api/permissions", token: true, body: "{}" })).status).toBe(403);
    // So is the hour after which a request pauses (decision 0100): read from anywhere, changed only at the computer.
    expect([relayDecision("GET", "/api/run-limit", false), relayDecision("PUT", "/api/run-limit", false)]).toEqual(["allow", 403]);
    // A device's copy catches up from anywhere, and what it changed without the Host goes back from anywhere too (decision 0105, step 3, 3a).
    expect([relayDecision("GET", "/api/changes", false), relayDecision("POST", "/api/changes/apply", false)]).toEqual(["allow", "allow"]);
    // What a command printed (decision 0103) is read at home and at the computer, not through the relay, although the chat itself is served.
    expect([relayDecision("GET", "/api/conversations/5/commands", false), relayDecision("GET", "/api/conversations/5", false)]).toEqual([403, "allow"]);
    const commands = await r.get("/api/conversations/5/commands", { token: true });
    expect([commands.status, commands.json().error]).toEqual([403, "not_available_remotely"]);
    // Everything else, including what only the Host's own machine may do, is simply not there.
    for (const path of ["/api/no-such-group", "/api/local-entry", "/api/local-workspace", "/api/local-console", "/oauth/mcp/result", "/oauth/mcp/callback", "/rpc"]) {
      expect([path, (await r.get(path, { token: true })).status]).toEqual([path, 404]);
    }
    expect((await r.send({ method: "POST", path: "/index.html", token: true, body: "{}" })).status).toBe(404);
    expect((await r.get("/", { headers: { upgrade: "websocket" } })).status).toBe(404);
    // A route that exists on the Host but is on neither list is not served through the relay, however it came to be there; at home it is.
    (r.f.host as unknown as { vm: { routes: Record<string, () => Promise<Response>> } }).vm.routes.probe = async () => Response.json({ probe: true });
    expect((await r.f.api("/api/probe")).status).toBe(200);
    expect((await r.get("/api/probe", { token: true })).status).toBe(404);
    // Every API group the web client calls has been decided: served, refused, or knowingly not there.
    const web = join(import.meta.dir, "../../../../../apps/linux/web"), called = new Set<string>();
    for (const file of await readdir(web)) if (file.endsWith(".ts")) for (const match of (await readFile(join(web, file), "utf8")).matchAll(/["'`]\/api\/([a-z0-9-]+)/g)) called.add(match[1]!);
    const notThere = new Set(["local-console", "local-entry", "local-workspace"]);
    expect([...called].filter(group => !(group in relayRoutes) && !relayRefused.has(group) && !notThere.has(group))).toEqual([]);
    // At home nothing is different: the same routes answer as they do without the gate (no relay refusal anywhere).
    for (const path of ["/api/health", "/api/computer", "/api/devices", "/api/conversations"]) expect(JSON.stringify(await (await r.f.api(path)).text())).not.toContain("not_available_remotely");
  });
}, 120_000);

test("RA-45b a group named like an object property is simply not there (never a crash), and a group written another way is decided as the Host reads it", async () => {
  await withRelay(async r => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      const reply = await r.get(`/api/${name}`, { token: true });
      expect([name, reply.status, reply.body.includes("TypeError")]).toEqual([name, 404, false]);
    }
    // The Host takes the group from the first segment that is not empty, decoded; the relay decides on that same group, so no spelling gets past a refusal.
    for (const path of ["/api//computer", "/api/%63omputer", "/api/computer/", "/api//%63omputer/x", "/api/./computer"]) {
      const reply = await r.get(path, { token: true });
      expect([path, reply.status, reply.json().error]).toEqual([path, 403, "not_available_remotely"]);
    }
    expect((await r.get("/api/%E0%A4%A", { token: true })).status).toBe(404);
    // A route that is served stays served by every spelling that reaches it.
    expect((await r.get("/api//conversations", { token: true })).status).toBe(200);
  });
}, 60_000);

test("RA-45c (decision 0105, step 3, 3a) a change made on a device without the Host goes back to it through the relay and is applied", async () => {
  await withRelay(async r => {
    const id = crypto.randomUUID();
    const reply = await r.send({ method: "POST", path: "/api/changes/apply", token: true, body: JSON.stringify({ id, kind: "todo.create", at: Date.now(), fields: { title: "Sent through the relay" } }) });
    expect([reply.status, reply.json().id, reply.json().result]).toEqual([200, id, "applied"]);
    expect((await r.f.host.profile.todos.list()).map(todo => todo.title)).toContain("Sent through the relay");
  }, { OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" });
}, 60_000);

test("RA-46 a request through the relay is seen at the address the tunnel reported, never as local; a loopback or unusable address is refused", async () => {
  await withRelay(async r => {
    const through = await r.get("/api/remote-access", { token: true, client: "203.0.113.7" });
    expect(through.json()).toEqual({ enabled: true, channel: "relay", client: "203.0.113.7", relay: { hostname } });
    expect(await r.f.json("/api/remote-access")).toEqual({ enabled: true, channel: "local", relay: { hostname } });
    for (const client of ["127.0.0.1", "0.0.0.0", "127.8.8.8"]) await expect(r.get("/api/health", { client })).rejects.toBeDefined();
    // Nothing was served to them and the channel is still healthy.
    expect((await r.get("/api/health", { client: "198.51.100.20" })).status).toBe(200);
  });
}, 60_000);

test("RA-47 the stage fails closed: a direct connection, bad or forged headers, a split header, many clients at once and quick reuse of ports", async () => {
  await withRelay(async r => {
    // A local process that connects to the listener directly has no mapping: it gets a refusal, not the Host.
    const direct = tls.connect({ host: "127.0.0.1", port: r.channel.port, servername: hostname, ca: r.cert });
    await once(direct, "secureConnect");
    direct.write(`GET /api/health HTTP/1.1\r\nhost: ${hostname}\r\nconnection: close\r\n\r\n`);
    const raw: Buffer[] = [];
    direct.on("data", piece => raw.push(piece as Buffer));
    direct.on("error", () => {});
    await once(direct, "close");
    expect(parse(Buffer.concat(raw))).toMatchObject({ status: 403 });
    // Bytes that are not exactly a PROXY header (garbage, a text header, the LOCAL command, an oversized length) close the connection and reach nothing.
    const bad = [Buffer.from("GET / HTTP/1.1\r\nHost: x\r\n\r\n"), Buffer.from("PROXY TCP4 203.0.113.7 192.0.2.1 50000 443\r\n"), proxyHeader("203.0.113.7", 50_000, 0x20), proxyHeader("203.0.113.7", 50_000, 0x21, 0xffff)];
    for (const bytes of bad) {
      const socket = net.connect(r.channel.socket);
      await once(socket, "connect");
      const received: Buffer[] = [];
      socket.on("data", piece => received.push(piece as Buffer));
      socket.on("error", () => {});
      const closed = once(socket, "close");
      socket.write(bytes);
      // Dropped at once: the tunnel's stage never opened a connection to the listener for it.
      await Bun.sleep(150);
      expect(r.channel.connections()).toBe(0);
      await closed;
      expect(Buffer.concat(received).length).toBe(0);
    }
    // A header that comes in pieces works.
    const pieces = await r.get("/api/remote-access", { token: true, split: true, client: "203.0.113.9" });
    expect([pieces.status, pieces.body.slice(0, 120)]).toEqual([200, expect.stringContaining("203.0.113.9")]);
    // Bytes that look like a header, sent inside the TLS stream, are data: they do not change who the Host thinks is there.
    const inside = await r.tunnel("203.0.113.10");
    const replies: Buffer[] = [];
    inside.on("data", piece => replies.push(piece as Buffer));
    inside.on("error", () => {});
    inside.write(Buffer.concat([proxyHeader("198.51.100.99"), Buffer.from(`GET /api/remote-access HTTP/1.1\r\nhost: ${hostname}\r\nx-forwarded-for: 198.51.100.99\r\nauthorization: Bearer ${r.token}\r\nconnection: close\r\n\r\n`)]));
    await once(inside, "close");
    expect(Buffer.concat(replies).toString("utf8")).not.toContain("198.51.100.99");
    // Fifty clients at once each see their own address, and no mapping is left behind.
    const many = await Promise.all(Array.from({ length: 50 }, (_, index) => r.get("/api/remote-access", { token: true, client: `203.0.113.${100 + index}` })));
    expect(many.map(reply => reply.json().client)).toEqual(Array.from({ length: 50 }, (_, index) => `203.0.113.${100 + index}`));
    for (let wait = 0; wait < 40 && r.channel.connections(); wait++) await Bun.sleep(25);
    expect(r.channel.connections()).toBe(0);
    // Ports are reused quickly by the system; a new connection never inherits an old one's address.
    for (let index = 0; index < 20; index++) expect((await r.get("/api/remote-access", { token: true, client: `198.51.100.${index + 1}` })).json().client).toBe(`198.51.100.${index + 1}`);
    // Only the Host's own user can reach the stage.
    expect((await stat(r.channel.socket)).mode & 0o777).toBe(0o600);
    expect((await stat(join(r.channel.socket, ".."))).mode & 0o777).toBe(0o700);
  });
}, 120_000);

test("RA-47b only the stage's own connection can borrow a mapping: the listener's peer must be the loopback address the stage connects from", async () => {
  await withRelay(async r => {
    const { policy } = r.channel;
    policy.clients.set(40_001, "203.0.113.9");
    const ask = (address: string, port = 40_001) => admitRelay(r.f.host, policy, new Request(`https://${hostname}/api/health`, { headers: { host: hostname } }),
      { requestIP: () => ({ address, port, family: "IPv4" }) } as never);
    expect(await ask("127.0.0.1")).toBeUndefined();
    // The same port number from another address (a local process on 127.0.0.2, or anything else) does not inherit the mapped client.
    for (const address of ["127.0.0.2", "127.8.8.8", "192.168.1.5", "::1"]) expect([address, (await ask(address))?.status]).toEqual([address, 403]);
    expect((await ask("127.0.0.1", 40_002))?.status).toBe(403);
    // Anything that goes wrong in the decision refuses the request and says nothing of it.
    const devices = r.f.host.devices as any, authenticate = devices.authenticate;
    devices.authenticate = async () => { throw new Error("boom: a detail that must not leave"); };
    try {
      const failed = await r.get("/api/health");
      expect([failed.status, failed.body.includes("boom")]).toEqual([500, false]);
    } finally { devices.authenticate = authenticate; }
    expect((await r.get("/api/health")).status).toBe(200);
  });
}, 60_000);

test("RA-49 the relay answers only to its own name and its own page: a wrong Host, a foreign Origin, forwarded headers, a cookie alone and the cookie's name", async () => {
  await withRelay(async r => {
    expect((await r.get("/api/health", { host: "other.relay.test" })).status).toBe(421);
    expect((await r.get("/api/health", { host: `${hostname}:443` })).status).toBe(200);
    const change = (headers: Record<string, string>, extra: Partial<Send> = {}) => r.send({ method: "PUT", path: "/api/presence", body: JSON.stringify({ tab: "abcd1234", visible: true }), headers, ...extra });
    for (const headers of [{ origin: "https://evil.example" }, { origin: "https://evil.example", "x-forwarded-host": "evil.example" }, { origin: `http://${hostname}` }, { origin: `${own}:8443` }] as Record<string, string>[]) {
      expect([JSON.stringify(headers), (await change(headers, { token: true })).status]).toEqual([JSON.stringify(headers), 403]);
    }
    // A forwarded protocol or host changes nothing: the name's own origin is the only one.
    expect((await change({ origin: "https://evil.example", "x-forwarded-proto": "https", "x-forwarded-host": hostname }, { token: true })).status).toBe(403);
    // A cookie alone, with no Origin, is not a page of this name; a token with no Origin is a client of ours (the command line), and the name's own Origin is the page.
    expect((await change({ cookie: `__Host-ox_device=${r.token}` })).json()).toEqual({ error: "origin_required" });
    expect((await change({}, { token: true })).status).not.toBe(403);
    const page = await change({ cookie: `__Host-ox_device=${r.token}`, origin: own });
    expect([200, 400]).toContain(page.status);
    // The old cookie's name does not carry a device on this channel, and signing out clears the name that does, with Secure.
    expect((await r.send({ method: "GET", path: "/api/conversations", headers: { cookie: `ox_device=${r.token}` } })).status).toBe(401);
    const out = await r.send({ method: "POST", path: "/api/logout", token: true, body: "{}" });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toMatch(/^__Host-ox_device=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0; Secure$/);
  });
}, 90_000);

test("RA-50 pairing is not offered through the relay yet, and what is tried there never touches the pairing code; RA-55 the unauthenticated session says nothing about the Host", async () => {
  await withRelay(async r => {
    const made = await r.f.json<any>("/api/devices/pairing", "POST");
    for (let attempt = 0; attempt < 8; attempt++) {
      const reply = await r.send({ method: "POST", path: "/api/pair", headers: { origin: own }, body: JSON.stringify({ code: "WRNG-CODE", name: "Attacker" }), client: `203.0.113.${attempt + 1}` });
      expect([reply.status, reply.json().error]).toEqual([403, "not_available_remotely"]);
    }
    // Eight wrong tries through the relay did not use up the code: the person at the Host still pairs with it.
    const paired = await r.f.api("/api/pair", "POST", { code: made.code, name: "Phone at the Host" });
    expect(paired.status).toBe(201);
    const session = await r.get("/api/session");
    expect(session.json()).toEqual({ paired: false, device: null });
    expect(Object.keys(await (await fetch(`${r.f.origin}/api/session`)).json())).toContain("host");
    // A change over 100 MB is refused at the door (the home network's limit is larger).
    const heavy = await r.send({ method: "POST", path: "/api/files", token: true, headers: { "content-type": "application/octet-stream", "content-length": String(100 * 1024 * 1024 + 1) } });
    expect(heavy.status).toBe(413);
  });
}, 60_000);

test("RA-51 with pairing through the relay turned on it is throttled, a wrong try never uses the code up, and the right code gives a browser its own cookie", async () => {
  await withRelay(async r => {
    const made = await r.f.json<any>("/api/devices/pairing", "POST");
    const pair = (code: string, client: string, name = "Phone") => r.send({ method: "POST", path: "/api/pair", headers: { origin: own }, body: JSON.stringify({ code, name }), client });
    // One try a second for the whole Host.
    expect((await pair("WRNG-CODE", "203.0.113.1")).status).toBe(403);
    const quick = await pair("WRNG-CODE", "203.0.113.2");
    expect([quick.status, quick.json().error]).toEqual([429, "too_many_pairing_attempts"]);
    // Five tries an address while a code lasts: the sixth is told to stop, from that address only.
    for (let index = 0; index < 4; index++) { await Bun.sleep(260); expect((await pair("WRNG-CODE", "203.0.113.1")).status).toBe(403); }
    await Bun.sleep(260);
    expect((await pair("WRNG-CODE", "203.0.113.1")).status).toBe(429);
    // Many wrong tries did not use the code up: it still pairs, at another address, and the browser gets the relay's own cookie, Secure.
    await Bun.sleep(260);
    const paired = await pair(made.code, "203.0.113.3", "Browser on cellular");
    expect(paired.status).toBe(201);
    const cookie = /^(__Host-ox_device=[^;]+); Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/.exec(paired.headers.get("set-cookie") ?? "")?.[1];
    expect(cookie).toBeDefined();
    // The page that pairs this way works through the relay with that cookie alone.
    expect((await r.get("/api/conversations", { headers: { cookie: cookie! }, client: "203.0.113.3" })).status).toBe(200);
    expect((await r.get("/api/session", { headers: { cookie: cookie! }, client: "203.0.113.3" })).json().paired).toBe(true);
    // The code is single use, and at home the five-wrong-tries rule is as it was.
    await Bun.sleep(260);
    expect((await pair(made.code, "203.0.113.4")).json().error).toContain("no active pairing code");
    const home = await r.f.json<any>("/api/devices/pairing", "POST");
    for (let index = 0; index < 5; index++) expect((await r.f.api("/api/pair", "POST", { code: "WRNG-CODE", name: "x" })).status).toBe(403);
    expect((await r.f.api("/api/pair", "POST", { code: home.code, name: "x" })).status).toBe(403);
  }, { OPENOX_REMOTE_ACCESS_PAIRING: "1" }, undefined, 250);
}, 60_000);

test("RA-51b the pairing throttle holds however the pairing path is written", async () => {
  await withRelay(async r => {
    await r.f.json("/api/devices/pairing", "POST");
    const pair = (path: string, client: string) => r.send({ method: "POST", path, headers: { origin: own }, body: JSON.stringify({ code: "WRNG-CODE", name: "Phone" }), client });
    const variants = ["/api/pair/", "/api/pair/x", "/api/%70air", "/api//pair"];
    // One try a second for the whole Host, whatever the spelling.
    expect((await pair("/api/pair", "203.0.113.1")).status).toBe(403);
    for (const path of variants) expect([path, (await pair(path, "203.0.113.2")).status]).toEqual([path, 429]);
    // Five tries an address, counted across spellings; the sixth is told to stop.
    r.channel.policy.pairing.intervalMs = 100;
    const tries: number[] = [];
    for (const path of ["/api/pair", ...variants]) { await Bun.sleep(120); tries.push((await pair(path, "203.0.113.3")).status); }
    expect(tries).toEqual([403, 403, 403, 403, 403]);
    await Bun.sleep(120);
    expect((await pair("/api/pair/x", "203.0.113.3")).status).toBe(429);
  }, { OPENOX_REMOTE_ACCESS_PAIRING: "1" }, undefined, 1_500);
}, 60_000);

test("RA-52 a client address that asks more than 30 times a minute without credentials is told to slow down; others and signed-in clients are not", async () => {
  await withRelay(async r => {
    for (let index = 0; index < 30; index++) expect((await r.get("/api/health", { client: "203.0.113.50" })).status).toBe(200);
    const slowed = await r.get("/api/health", { client: "203.0.113.50" });
    expect([slowed.status, slowed.headers.get("retry-after")]).toEqual([429, "60"]);
    expect((await r.get("/api/health", { client: "203.0.113.51" })).status).toBe(200);
    expect((await r.get("/api/conversations", { client: "203.0.113.50", token: true })).status).toBe(200);
    // A made-up credential is not a credential.
    expect((await r.get("/api/conversations", { client: "203.0.113.50", headers: { authorization: "Bearer not-a-device" } })).status).toBe(429);
  });
}, 90_000);

test("RA-52b what is kept for an address without credentials stays small however often it asks, one warning is logged for it, and only so many addresses are kept", async () => {
  await withRelay(async r => {
    for (let index = 0; index < 70; index++) await r.get("/api/health", { client: "203.0.113.60" });
    // 30 were served and 40 told to slow down; the count never holds more than the limit and one, and the warning is logged once, not forty times.
    expect(r.channel.policy.unauthenticated.get("203.0.113.60")!.times.length).toBeLessThanOrEqual(31);
    expect(r.f.host.logs.page({ category: "relay", query: "too many requests" }).logs).toHaveLength(1);
    // However many addresses ask, only so many are kept, so a flood of addresses cannot grow the Host or make each request scan them all.
    const policy = relayPolicy(hostname, 30, 1_000, 100);
    for (let index = 0; index < 1_500; index++) {
      policy.clients.set(50_000 + index, `2001:db8::${index.toString(16)}`);
      const stub = { requestIP: () => ({ address: "127.0.0.1", port: 50_000 + index, family: "IPv4" }) } as never;
      await admitRelay(r.f.host, policy, new Request(`https://${hostname}/api/health`, { headers: { host: hostname } }), stub);
    }
    expect(policy.unauthenticated.size).toBeLessThanOrEqual(100);
    // The newest addresses are the ones kept.
    expect(policy.unauthenticated.has(`2001:db8::${(1_499).toString(16)}`)).toBe(true);
    expect(policy.unauthenticated.has("2001:db8::0")).toBe(false);
  });
}, 90_000);

const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const observe = () => callTool("ox_computer_observe", { purpose: "Look at the screen" });

/** A scripted model for chats that look at the screen and say what the tool answered, and the helpers to speak to a chat from home or through the relay. `plan` may answer first. */
async function screenChats(r: Relay, plan?: (messages: Wire[], hit: Hit) => Response | undefined) {
  const { f } = r;
  f.on(deepseekChat, hit => {
    const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
    return plan?.(messages, hit) ?? (last.role === "tool" ? completions(`TOOL SAID ${textOf(last.content)}`) : observe());
  });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
  await f.host.updateSettings({ computerUse: true });
  const answers = (view: unknown) => [...JSON.stringify(view).matchAll(/TOOL SAID ((?:[^"\\]|\\.)*)/g)].map(match => match[1]!);
  const turns = async (id: number, count: number) => answers(await f.until(() => f.json<any>(`/api/conversations/${id}`), value => !value.busy && answers(value).length >= count));
  const begin = async (viaRelay: boolean) => {
    const made = viaRelay ? (await r.send({ method: "POST", path: "/api/conversations", token: true, body: "{}" })).json() : await f.json<any>("/api/conversations", "POST", {});
    return made.id as number;
  };
  const speak = async (id: number, viaRelay: boolean, text: string) => {
    if (viaRelay) expect((await r.send({ method: "POST", path: `/api/conversations/${id}/messages`, token: true, body: JSON.stringify({ text }) })).status).toBeLessThan(300);
    else await f.json(`/api/conversations/${id}/messages`, "POST", { text });
  };
  /** The first message the person sent in a chat, as the message actions name it. */
  const firstEntry = async (id: number) => (await f.json<any>(`/api/conversations/${id}`)).blocks.find((block: any) => block.kind.type === "userText").kind.entry as number;
  return { answers, turns, begin, speak, firstEntry, refusal: "can't be used from this connection" };
}

test("RA-45d (decision 0105, step 3, 3c) a card answered on a device without the Host goes back through the relay and is given, as an answer through the relay's respond route is: the chat's work is relay work from then on (decision 0084)", async () => {
  await withRelay(async r => {
    const { f } = r;
    const { begin, speak } = await screenChats(r, messages => messages.at(-1)!.role === "user" ? callTool("execute", { purpose: "Add a to-do",
      source: `return await ox.todo.create({ purpose: "Add a to-do", title: "Water the plants" });` }) : undefined);
    // The person wants to be asked before a to-do is added; by itself it takes no card (decision 0297).
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.todo.create", policy: "ask" })).status).toBe(200);
    const home = await begin(false);
    await speak(home, false, "Remind me to water the plants.");
    const waiting = await f.until(() => f.json<any>(`/api/conversations/${home}`), view => !!view.pendingPrompt);
    expect(f.host.relayChats.has(home)).toBe(false);
    const id = crypto.randomUUID();
    const reply = await r.send({ method: "POST", path: "/api/changes/apply", token: true,
      body: JSON.stringify({ id, kind: "card.answer", at: Date.now(), fields: { chat: home, card: waiting.pendingPrompt.id, answer: "Approve" } }) });
    expect([reply.status, reply.json().id, reply.json().result, f.host.relayChats.has(home)]).toEqual([200, id, "applied", true]);
  }, { OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" });
}, 60_000);

test("RA-53 a chat started through the relay cannot use the computer, though computer use is on, and it is the person's own again when they speak at home", async () => {
  await withRelay(async r => {
    const { turns, begin, speak, refusal } = await screenChats(r);
    // Started through the relay: refused at the action boundary with a reason the agent can say.
    const away = await begin(true);
    await speak(away, true, "Please look at my screen.");
    expect((await turns(away, 1))[0]).toContain(refusal);
    // Started at home: not refused for where it came from (the tool goes on to the computer and finds no Mac app connected).
    const home = await begin(false);
    await speak(home, false, "Please look at my screen.");
    expect((await turns(home, 1))[0]).not.toContain(refusal);
    // A home message in the relay chat makes it the person's own again; a relay message in the home chat makes it relay work.
    await speak(away, false, "Please look at my screen, from home.");
    const second = await turns(away, 2);
    expect([second[0]?.includes(refusal), second[1]?.includes(refusal)]).toEqual([true, false]);
    await speak(home, true, "Please look at my screen again.");
    const third = await turns(home, 2);
    expect([third[0]?.includes(refusal), third[1]?.includes(refusal)]).toEqual([false, true]);
    // With the screen gate on for the relay, a relay chat is not refused for where it came from.
    process.env.OPENOX_REMOTE_ACCESS_SCREEN = "1";
    try {
      const gated = await begin(true);
      await speak(gated, true, "Please look at my screen.");
      expect((await turns(gated, 1))[0]).not.toContain(refusal);
      // The computer routes are no longer refused for being remote either; the bridge never is served.
      expect((await r.get("/api/computer", { token: true })).body).not.toContain("not_available_remotely");
      expect((await r.get("/api/computer/bridge", { token: true })).status).toBe(404);
    } finally { delete process.env.OPENOX_REMOTE_ACCESS_SCREEN; }
  });
}, 180_000);

test("RA-53b work a relay chat starts somewhere else is relay work too: a chat its agent starts, a rerun of its message, and a branch of it", async () => {
  await withRelay(async r => {
    const { f } = r;
    const { turns, begin, speak, firstEntry, refusal } = await screenChats(r, messages => {
      const asked = messages.some(message => message.role === "user" && textOf(message.content).includes("start another chat"));
      if (!asked) return undefined;
      return messages.at(-1)!.role === "tool" ? completions("STARTED")
        : callTool("execute", { purpose: "Start a chat", source: `return await ox.conversation.start({ purpose: "Start a chat", prompt: "Please look at my screen." });` });
    });
    const known = new Set<number>();
    const another = async () => (await f.until(async () => ((await f.json<any>("/api/conversations")).items as { id: number }[]).find(item => !known.has(item.id)), value => !!value))!.id;
    // The agent in a relay chat starts another chat: that chat's work is relay work, and cannot use the computer.
    const away = await begin(true);
    known.add(away);
    await speak(away, true, "Please start another chat for me.");
    const started = await another();
    expect((await turns(started, 1))[0]).toContain(refusal);
    expect(f.host.relayChats.has(started)).toBe(true);
    // The same agent at home: the chat it starts is not marked, and is not refused for where it came from.
    const home = await begin(false);
    known.add(started).add(home);
    await speak(home, false, "Please start another chat for me, from home.");
    const fromHome = await another();
    expect((await turns(fromHome, 1))[0]).not.toContain(refusal);
    expect(f.host.relayChats.has(fromHome)).toBe(false);
    // Edited and run again through the relay, a home chat's message lands in a new chat, which is relay work.
    const plain = await begin(false);
    await speak(plain, false, "Please look at my screen.");
    expect((await turns(plain, 1))[0]).not.toContain(refusal);
    const rerun = await r.send({ method: "POST", path: `/api/conversations/${plain}/rerun`, token: true, body: JSON.stringify({ entry: await firstEntry(plain), text: "Please look at my screen, from outside." }) });
    expect(rerun.status).toBe(202);
    expect((await turns(rerun.json().id, 1))[0]).toContain(refusal);
    // A branch made through the relay is relay work from the start.
    const other = await begin(false);
    await speak(other, false, "Please look at my screen.");
    await turns(other, 1);
    const branch = await r.send({ method: "POST", path: `/api/conversations/${other}/branch`, token: true, body: JSON.stringify({ entry: await firstEntry(other) }) });
    expect(branch.status).toBe(201);
    expect(f.host.relayChats.has(branch.json().id)).toBe(true);
  });
}, 240_000);

test("RA-53c only an instruction the person sends marks or clears a chat, a rerun starts as its parent was unless the person typed it at home, and the marks survive a restart", async () => {
  await withRelay(async r => {
    const { f } = r;
    const { begin, speak, turns, firstEntry } = await screenChats(r);
    const marked = (id: number) => f.host.relayChats.has(id);
    const through = (method: string, path: string, body: object = {}) => r.send({ method, path, token: true, body: JSON.stringify(body) });
    const home = await begin(false);
    await speak(home, false, "Please look at my screen.");
    await turns(home, 1);
    // Opening, reading, favouriting or stopping a chat through the relay hands the agent nothing, so the chat stays the person's own.
    for (const [method, path, body] of [["POST", `/api/conversations/${home}/read`, {}], ["PATCH", `/api/conversations/${home}`, { favorite: true }], ["POST", `/api/conversations/${home}/stop`, {}]] as const) {
      await through(method, path, body);
      expect([path, marked(home)]).toEqual([path, false]);
    }
    // A card answered through the relay is the relay's instruction to the agent; so is a message.
    await through("POST", `/api/conversations/${home}/respond`, { promptId: "none", answer: "yes" });
    expect(marked(home)).toBe(true);
    // At home, the same things do not hand it back: only the person's own message there does (the web page reads a chat as it opens it).
    await f.api(`/api/conversations/${home}/read`, "POST", {});
    await f.api(`/api/conversations/${home}`, "PATCH", { favorite: true });
    await f.api(`/api/conversations/${home}/respond`, "POST", { promptId: "none", answer: "yes" });
    expect(marked(home)).toBe(true);
    // A rerun at home starts as its parent was, unless the person typed the new words themselves.
    const kept = await f.json<any>(`/api/conversations/${home}/rerun`, "POST", { entry: await firstEntry(home) });
    expect(marked(kept.id)).toBe(true);
    await turns(kept.id, 1);
    const away = await begin(true);
    await speak(away, true, "Please look at my screen.");
    await turns(away, 1);
    expect(marked(away)).toBe(true);
    const typed = await f.json<any>(`/api/conversations/${away}/rerun`, "POST", { entry: await firstEntry(away), text: "Please look at my screen, typed at home." });
    expect(marked(typed.id)).toBe(false);
    await turns(typed.id, 1);
    // A message at home clears the chat it is sent in, and nothing else; a restart keeps all of this.
    expect(marked(kept.id)).toBe(true);
    await speak(kept.id, false, "Please look at my screen, from home.");
    expect(marked(kept.id)).toBe(false);
    await turns(kept.id, 2);
    await f.host.relayChats.flush();
    expect((await stat(join(f.host.paths.data, "relay-chats.json"))).mode & 0o777).toBe(0o600);
    await f.restart();
    expect([marked(home), marked(away), marked(kept.id), marked(typed.id)]).toEqual([true, true, false, false]);
    // Chat numbers belong to a Profile: another Profile's file is not read as this one's.
    const file = join(f.host.paths.data, "relay-chats.json");
    expect((await RelayChats.open(file, "another-profile", () => {})).has(home)).toBe(false);
    expect((await RelayChats.open(file, f.host.settings.profile.id, () => {})).has(home)).toBe(true);
  });
}, 240_000);

/** A reply that has started and goes on until the connection is closed, as a long answer would. */
const held = (hit: Hit) => new Response(new ReadableStream({ start(controller) {
  controller.enqueue(new TextEncoder().encode(chunk({ role: "assistant", content: "Working on it" }, null)));
  hit.signal.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")), { once: true });
} }), { headers: { "content-type": "text/event-stream" } });

test("RA-53h the marks can't be pushed out or forged: only a chat that exists is marked, a message at home that is refused does not clear one, and a damaged record keeps the relay off", async () => {
  await withRelay(async r => {
    const { f } = r;
    const { begin, speak, turns } = await screenChats(r, (messages, hit) => messages.some(message => message.role === "user" && textOf(message.content).includes("hold on")) ? held(hit) : undefined);
    const mine = await begin(true);
    await speak(mine, true, "Please look at my screen.");
    await turns(mine, 1);
    // A flood of requests for chats that are not there marks nothing, so it pushes nothing out.
    const before = f.host.relayChats.count();
    for (let n = 0; n < 25; n++) await r.send({ method: "POST", path: `/api/conversations/${900_000 + n}/messages`, token: true, body: JSON.stringify({ text: "x" }) });
    expect([f.host.relayChats.count(), f.host.relayChats.has(mine)]).toEqual([before, true]);
    // A message at home that is refused (the chat is still working, or nothing was written) did not reach the agent: the chat is still relay work, in either form of the request.
    await speak(mine, true, "hold on a moment");
    await f.until(async () => (await f.json<any>(`/api/conversations/${mine}`)).busy, busy => busy);
    expect((await f.api(`/api/conversations/${mine}/messages`, "POST", { text: "Please look at my screen, from home." })).status).toBe(409);
    expect((await f.api(`/api/conversations/${mine}/messages`, "POST", { text: "again", requestId: crypto.randomUUID() })).status).toBe(409);
    expect((await f.api(`/api/conversations/${mine}/messages`, "POST", { text: "" })).status).toBe(400);
    expect(f.host.relayChats.has(mine)).toBe(true);
    // Once it is free, a message at home that is accepted makes it the person's own, in either form.
    await f.json(`/api/conversations/${mine}/stop`, "POST", {});
    await f.until(async () => (await f.json<any>(`/api/conversations/${mine}`)).busy, busy => !busy);
    expect((await f.api(`/api/conversations/${mine}/messages`, "POST", { text: "Please look at my screen, from home.", requestId: crypto.randomUUID() })).status).toBeLessThan(300);
    expect(f.host.relayChats.has(mine)).toBe(false);
    const other = await begin(true);
    await speak(other, true, "Please look at my screen.");
    await turns(other, 1);
    expect((await f.api(`/api/conversations/${other}/messages`, "POST", { text: "Please look at my screen, once more." })).status).toBeLessThan(300);
    expect(f.host.relayChats.has(other)).toBe(false);
    await turns(other, 2);
    // A chat that is deleted takes its mark with it.
    f.host.relayChats.add(other);
    expect((await f.api(`/api/conversations/${other}`, "DELETE")).status).toBe(200);
    expect(f.host.relayChats.has(other)).toBe(false);
    // A damaged record is not read as an empty one: the relay stays off, and the Host itself goes on.
    const file = join(f.host.paths.data, "relay-chats.json");
    await f.host.relayChats.flush();
    await Bun.write(file, "{ not json");
    const warned: string[] = [];
    const damaged = await RelayChats.open(file, f.host.settings.profile.id, message => warned.push(message));
    expect([damaged.damaged, warned.length]).toEqual([true, 1]);
    // Nothing is written over a record that could not be read.
    damaged.add(5);
    await damaged.flush();
    expect(await Bun.file(file).text()).toBe("{ not json");
    const saved = f.host.relayChats;
    f.host.relayChats = damaged;
    try {
      await expect(startRelayChannel(f.host, { directory: join(tmpdir(), "ox-relay-never"), hostname, tls: { cert: "", key: "" } })).rejects.toThrow(/damaged/);
      // As the serve command starts it: the Host goes on without the relay (the certificate files are never read), and nothing is listening.
      Object.assign(process.env, { OPENOX_RELAY_HOSTNAME: hostname, OPENOX_RELAY_CERT: join(tmpdir(), "ox-relay-never", "cert.pem"), OPENOX_RELAY_KEY: join(tmpdir(), "ox-relay-never", "key.pem") });
      expect(await startRemoteAccess(f.host, join(tmpdir(), "ox-relay-never"))).toBeUndefined();
    } finally {
      f.host.relayChats = saved;
      for (const name of ["OPENOX_RELAY_HOSTNAME", "OPENOX_RELAY_CERT", "OPENOX_RELAY_KEY"]) delete process.env[name];
    }
    await rm(file, { force: true });
    expect((await RelayChats.open(file, f.host.settings.profile.id, () => {})).damaged).toBe(false);
  });
}, 120_000);

test("RA-53g a task the relay writes can run later, but what it starts is relay work and can't use the computer; the same task written at home can", async () => {
  await withRelay(async r => {
    const { f } = r;
    const { turns, refusal } = await screenChats(r, messages => {
      if (!messages.some(message => message.role === "user" && textOf(message.content).includes("start another chat"))) return undefined;
      return messages.at(-1)!.role === "tool" ? completions("STARTED")
        : callTool("execute", { purpose: "Start a chat", source: `return await ox.conversation.start({ purpose: "Start a chat", prompt: "Please look at my screen." });` });
    });
    const write = async (viaRelay: boolean, name: string) => {
      const body = { name, prompt: "Please start another chat for me.", recurrence: { type: "once", fireAt: Date.now() + 2_000 }, enabled: true };
      const headers = { "idempotency-key": crypto.randomUUID() };
      if (viaRelay) expect((await r.send({ method: "POST", path: "/api/schedules", token: true, headers, body: JSON.stringify(body) })).status).toBe(201);
      else await f.json("/api/schedules", "POST", body, headers);
    };
    const looked = async (seen: Set<number>) => {
      const child = await f.until(async () => ((await f.json<any>("/api/conversations")).items as { id: number; title: string }[]).find(item => !seen.has(item.id) && item.title.includes("look at my screen")), value => !!value);
      expect(child).toBeDefined();
      seen.add(child!.id);
      return child!.id;
    };
    const seen = new Set<number>();
    await write(true, "Written through the relay");
    const fromRelay = await looked(seen);
    expect((await turns(fromRelay, 1))[0]).toContain(refusal);
    expect(f.host.relayChats.has(fromRelay)).toBe(true);
    await write(false, "Written at home");
    const fromHome = await looked(seen);
    expect((await turns(fromHome, 1))[0]).not.toContain(refusal);
    // A task written at home and then changed through the relay is relay work from then on; changed again at home it is the person's own.
    const edit = async (viaRelay: boolean, id: string, fireAfter: number) => {
      const body = { name: "Edited", prompt: "Please start another chat for me.", condition: null, deadline: null, recurrence: { type: "once", fireAt: Date.now() + fireAfter } };
      if (viaRelay) expect((await r.send({ method: "PATCH", path: `/api/schedules/${id}`, token: true, body: JSON.stringify(body) })).status).toBe(200);
      else await f.json(`/api/schedules/${id}`, "PATCH", body);
    };
    const later = async (name: string) => (await f.json<any>("/api/schedules", "POST", { name, prompt: "Please start another chat for me.", recurrence: { type: "once", fireAt: Date.now() + 3_600_000 }, enabled: true },
      { "idempotency-key": crypto.randomUUID() })).schedule.id as string;
    const mine = await later("Written at home, changed through the relay");
    await edit(true, mine, 2_000);
    expect((await turns(await looked(seen), 1))[0]).toContain(refusal);
    const back = await later("Written at home, changed through the relay, then at home");
    await edit(true, back, 3_600_000);
    await edit(false, back, 2_000);
    expect((await turns(await looked(seen), 1))[0]).not.toContain(refusal);
    // A repeating task runs only for the person at home, so a change from outside would stop it without a word: it says so instead. Pausing it from there works.
    const daily = { name: "Daily look", prompt: "Say the plan.", condition: null, deadline: null, recurrence: { type: "daily", hour: 8, minute: 0, timeZone: "UTC" } };
    const kept = (await f.json<any>("/api/schedules", "POST", { ...daily, operations: ["notify"], enabled: true }, { "idempotency-key": crypto.randomUUID() })).schedule.id as string;
    const refused = await r.send({ method: "PATCH", path: `/api/schedules/${kept}`, token: true, body: JSON.stringify({ ...daily, name: "Changed from outside" }) });
    expect([refused.status, refused.body.includes("home network"), f.host.relayChats.hasTask(kept)]).toEqual([403, true, false]);
    const row = async () => ((await f.json<any>("/api/schedules")).schedules as { id: string; name: string; state: string }[]).find(item => item.id === kept)!;
    expect(await row()).toMatchObject({ name: "Daily look", state: "active" });
    expect((await r.send({ method: "PUT", path: `/api/schedules/${kept}`, token: true, body: JSON.stringify({ enabled: false }) })).status).toBe(200);
    expect((await row()).state).toBe("paused");
    // A task that is deleted takes its record with it, so a Host that has run for years keeps nothing for tasks that are gone.
    const written = ((await f.json<any>("/api/schedules")).schedules as { id: string; name: string }[]).find(item => item.name === "Written through the relay")!;
    expect(f.host.relayChats.hasTask(written.id)).toBe(true);
    expect((await f.api(`/api/schedules/${written.id}`, "DELETE")).status).toBe(200);
    expect(f.host.relayChats.hasTask(written.id)).toBe(false);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);

test("RA-53i a follow-up a relay chat's agent sets up is relay work when it runs, even after the person has spoken in that chat at home", async () => {
  await withRelay(async r => {
    const { f } = r;
    const latest = (messages: Wire[]) => textOf(messages.filter(message => message.role === "user").at(-1)?.content);
    const { begin, speak, turns, refusal } = await screenChats(r, messages => {
      const asked = latest(messages), tool = messages.at(-1)!.role === "tool";
      if (asked.includes("set up a follow-up")) return tool ? completions("SET UP")
        : callTool("execute", { purpose: "Set up a follow-up", source: `return await ox.schedule.create({ purpose: "Follow up", name: "Follow-up", request: "set up a follow-up", frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 3_600_000).toISOString())}, conversation: "current", prompt: "Please start another chat for me." });` });
      if (asked.includes("start another chat")) return tool ? completions("STARTED")
        : callTool("execute", { purpose: "Start a chat", source: `return await ox.conversation.start({ purpose: "Start a chat", prompt: "Please look at my screen." });` });
      return undefined;
    });
    // The person lets the agent set up tasks without asking, so nothing waits on a card.
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.schedule.create", policy: "allow" })).status).toBe(200);
    const away = await begin(true);
    await speak(away, true, "Please set up a follow-up.");
    const [schedule] = await f.until(async () => (await f.json<any>("/api/schedules")).schedules as { id: string }[], list => list.length > 0);
    expect(schedule).toBeDefined();
    expect(f.host.relayChats.hasTask(schedule!.id)).toBe(true);
    await f.until(async () => (await f.json<any>(`/api/conversations/${away}`)).busy, busy => !busy);
    // The person speaks in that chat at home: it is theirs again, and what was set up in it from the relay still is not.
    await speak(away, false, "Hello from home.");
    await turns(away, 1);
    expect(f.host.relayChats.has(away)).toBe(false);
    await f.json(`/api/schedules/${schedule!.id}/run`, "POST", {});
    const child = await f.until(async () => ((await f.json<any>("/api/conversations")).items as { id: number; title: string }[]).find(item => item.title.includes("look at my screen")), value => !!value);
    expect(child).toBeDefined();
    expect((await turns(child!.id, 1))[0]).toContain(refusal);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 120_000);

test("RA-64 with the gate off nothing listens, nothing is made, and the session and the status route are as before", async () => {
  await fixture(async f => {
    expect((await f.api("/api/remote-access")).status).toBe(404);
    expect(await readdir(f.host.paths.data)).not.toContain("remote-access");
    expect(await readdir(f.host.paths.data)).not.toContain("relay-chats.json");
    expect(Object.keys(await (await fetch(`${f.origin}/api/session`)).json())).toEqual(expect.arrayContaining(["paired", "host"]));
    expect(f.host.relayChannel).toBeNull();
  }, { OPENOX_REMOTE_ACCESS: "0" }, alone);
}, 60_000);

test("RA-44 the serve command with the gate on and a name and a certificate starts the relay channel beside the Host, serves through it, and takes it away with the Host", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ox-relay-serve-"));
  const root = join(import.meta.dir, "../../../../..");
  const { cert, key } = await certificate(directory);
  const data = join(directory, "data");
  const environment = { PATH: process.env.PATH!, HOME: directory, OPENOX_REMOTE_ACCESS: "1", OPENOX_RELAY_HOSTNAME: hostname, OPENOX_RELAY_CERT: join(directory, "cert.pem"), OPENOX_RELAY_KEY: join(directory, "key.pem") };
  const run = (...args: string[]) => Bun.spawn([process.execPath, "apps/linux/src/main.ts", ...args, "--data", data], { cwd: root, env: environment, stdout: "pipe", stderr: "pipe" });
  const child = run("serve", "--port", "0", "--name", "Relay serve");
  const socket = join(data, "remote-access", "relay.sock");
  try {
    for (let wait = 0; wait < 600 && !existsSync(socket); wait++) await Bun.sleep(50);
    expect(existsSync(socket)).toBe(true);
    const made = run("token", "--name", "Relay reader");
    const token = (await new Response(made.stdout).text()).split("OX_HOST_TOKEN=")[1]!.trim();
    await made.exited;
    expect((await sendThrough(socket, cert, token, { path: "/api/health" })).status).toBe(200);
    const status = await sendThrough(socket, cert, token, { path: "/api/remote-access", token: true, client: "203.0.113.77" });
    expect(status.json()).toEqual({ enabled: true, channel: "relay", client: "203.0.113.77", relay: { hostname } });
    expect(((await stat(socket)).mode & 0o777).toString(8)).toBe("600");
    child.kill("SIGTERM");
    await child.exited;
    expect(existsSync(socket)).toBe(false);
    // With the gate on but no certificate given, nothing is started and the Host still serves at home.
    const bare = Bun.spawn([process.execPath, "apps/linux/src/main.ts", "serve", "--port", "0", "--data", join(directory, "bare")], { cwd: root, env: { PATH: process.env.PATH!, HOME: directory, OPENOX_REMOTE_ACCESS: "1" }, stdout: "pipe", stderr: "pipe" });
    await Bun.sleep(4_000);
    expect(existsSync(join(directory, "bare", "remote-access", "relay.sock"))).toBe(false);
    bare.kill("SIGTERM");
    await bare.exited;
  } finally {
    child.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

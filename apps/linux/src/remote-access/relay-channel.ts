import net from "node:net";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Host } from "../host";
import { startServer } from "../server";
import { readProxyV2 } from "./proxy-protocol";
import { relayPolicy, unusableClient, type RelayPolicy } from "./relay-policy";

/** Decision 0084: the relay channel. The tunnel client's local target is a Unix socket (mode 0600) in a 0700 directory; for each connection this stage reads one strictly validated
 * PROXY v2 header, opens a loopback TCP connection to a second listener that serves the relay list (with the name's certificate), records the client address against that
 * connection's local port, and pipes the rest. A request on that listener with no recorded port is refused, so a local process that connects to it directly gets nothing. */
export type RelayChannel = { socket: string; port: number; hostname: string; policy: RelayPolicy; connections: () => number; stop(): Promise<void> };

const headerWait = 3_000;

export async function startRelayChannel(host: Host, options: { directory: string; hostname: string; tls: { cert: string; key: string }; unauthenticatedPerMinute?: number; pairingIntervalMs?: number }): Promise<RelayChannel> {
  // A record of relay chats that cannot be read is not an empty one: with no marks, work that came through the relay could use the computer.
  if (host.relayChats.damaged) throw new Error("The record of the chats that came through the relay is damaged, so the relay stays off until it is looked at.");
  mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  chmodSync(options.directory, 0o700);
  const socket = join(options.directory, "relay.sock");
  rmSync(socket, { force: true });
  const policy = relayPolicy(options.hostname, options.unauthenticatedPerMinute, options.pairingIntervalMs);
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0, tls: options.tls, relay: policy });
  const open = new Set<net.Socket>();
  const stage = net.createServer(connection => {
    open.add(connection);
    let pending = Buffer.alloc(0), downstream: net.Socket | undefined, mapped: number | undefined;
    const unmap = () => {
      if (mapped === undefined) return;
      policy.clients.delete(mapped);
      mapped = undefined;
    };
    const drop = () => { connection.destroy(); downstream?.destroy(); };
    const waiting = setTimeout(drop, headerWait);
    connection.on("error", drop);
    connection.on("close", () => { clearTimeout(waiting); open.delete(connection); downstream?.destroy(); unmap(); });
    const first = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const header = readProxyV2(pending);
      if (header === "short") return;
      if (header === "invalid" || unusableClient(header.address)) { host.logs.warning("relay", "a connection to the tunnel's socket did not start with a usable PROXY header"); drop(); return; }
      clearTimeout(waiting);
      connection.off("data", first);
      connection.pause();
      const rest = pending.subarray(header.length);
      downstream = net.connect({ host: "127.0.0.1", port: server.port! }, () => {
        mapped = downstream!.localPort;
        policy.clients.set(mapped!, header.address);
        if (rest.length) downstream!.write(rest);
        connection.pipe(downstream!);
        downstream!.pipe(connection);
        connection.resume();
      });
      downstream.on("error", drop);
      downstream.on("close", () => {
        unmap();
        if (connection.destroyed) return;
        if (!downstream?.readableEnded) { connection.destroy(); return; }
        connection.setTimeout(headerWait, drop);
        connection.destroySoon();
      });
    };
    connection.on("data", first);
  });
  await new Promise<void>((resolve, reject) => { stage.once("error", reject); stage.listen(socket, resolve); });
  chmodSync(socket, 0o600);
  host.logs.info("relay", `relay channel for ${options.hostname} listening on ${socket}`);
  return { socket, port: server.port!, hostname: options.hostname, policy, connections: () => policy.clients.size,
    async stop() {
      for (const connection of open) connection.destroy();
      await new Promise<void>(resolve => stage.close(() => resolve()));
      server.stop(true);
      rmSync(socket, { force: true });
    } };
}

import { join } from "node:path";
import type { Host } from "../host";
import { remoteAccessEnabled } from "../config";
import { startRelayChannel, type RelayChannel } from "./relay-channel";

/** Decision 0084, the manual proof (phase P1): with the gate on and a name and a certificate for it given by hand, the relay channel starts beside the Host and a tunnel client can be
 * pointed at its socket. Enrollment, certificates from the service and the connector come later; with the gate off, or without all three, nothing starts. */
export async function startRemoteAccess(host: Host, data: string): Promise<RelayChannel | undefined> {
  if (!remoteAccessEnabled()) return undefined;
  const hostname = process.env.OPENOX_RELAY_HOSTNAME, cert = process.env.OPENOX_RELAY_CERT, key = process.env.OPENOX_RELAY_KEY;
  if (!hostname || !cert || !key) {
    host.logs.warning("relay", "remote access is on, but OPENOX_RELAY_HOSTNAME, OPENOX_RELAY_CERT and OPENOX_RELAY_KEY are not all set, so no relay channel was started");
    return undefined;
  }
  if (host.relayChats.damaged) {
    host.logs.error("relay", "the record of the chats that came through the relay is damaged, so no relay channel was started; remove data/relay-chats.json once it has been looked at");
    return undefined;
  }
  const channel = await startRelayChannel(host, { directory: join(data, "remote-access"), hostname, tls: { cert: await Bun.file(cert).text(), key: await Bun.file(key).text() } });
  host.relayChannel = { hostname };
  return channel;
}

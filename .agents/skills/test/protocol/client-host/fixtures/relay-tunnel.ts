import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import net from "node:net";

/** Decision 0084: pieces for the relay tests: a certificate made for one name and trusted by a test's own connection only, and what a tunnel client sends for a client address. */
export const proxyHeader = (address: string, port = 50_000, command = 0x21, length?: number) => {
  const body = Buffer.alloc(12);
  Buffer.from(address.split(".").map(Number)).copy(body, 0);
  body.writeUInt16BE(port, 8);
  body.writeUInt16BE(443, 10);
  const head = Buffer.alloc(4);
  head[0] = command;
  head[1] = 0x11;
  head.writeUInt16BE(length ?? body.length, 2);
  return Buffer.concat([Buffer.from("0d0a0d0a000d0a515549540a", "hex"), head, body]);
};

export async function relayCertificate(directory: string, hostname: string) {
  const made = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(directory, "key.pem"), "-out", join(directory, "cert.pem"),
    "-days", "1", "-subj", `/CN=${hostname}`, "-addext", `subjectAltName=DNS:${hostname}`]);
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`);
  const cert = await readFile(join(directory, "cert.pem"), "utf8");
  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  return { cert, key: await readFile(join(directory, "key.pem"), "utf8"), spki };
}

/** A local TCP port that a browser can be pointed at: each connection goes to the channel's socket after a PROXY header for `client`, as a tunnel client would send it. */
export async function tunnelPort(socket: string, client: string) {
  const server = net.createServer(connection => {
    const stage = net.connect(socket);
    stage.write(proxyHeader(client));
    connection.pipe(stage);
    stage.pipe(connection);
    connection.on("error", () => stage.destroy());
    stage.on("error", () => connection.destroy());
    connection.on("close", () => stage.destroy());
    stage.on("close", () => connection.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as net.AddressInfo).port, stop: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

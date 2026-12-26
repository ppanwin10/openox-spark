import type { Socket, TCPSocketListener } from "bun";

type Wire = { up?: Socket; queue: Uint8Array[]; closed: boolean; dead: boolean; free: number };
export type Weather = { mode: "ok" | "silent" | "refused" | "starting"; delay: number; kbps: number };

/** The road between a device and its Host, which a test can break. `silent`: connections open and nothing comes; `refused`: nothing listens; `starting`: Tailscale
 * answers 502 for a Host that isn't up; `delay` ms each way and `kbps` down for a weak signal. `die()`: the connections open now never answer again and nobody says
 * so, as when a phone changes network. Loopback only. */
export function weakNetwork(host: () => number) {
  const weather: Weather = { mode: "ok", delay: 0, kbps: 0 }, wires = new Set<Socket<Wire>>(), waiting = new Map<Socket<any>, Uint8Array[]>();
  const paths: string[] = [];
  const flush = (socket: Socket<any>) => {
    const parts = waiting.get(socket) ?? [];
    while (parts.length) {
      const sent = Math.max(0, socket.write(parts[0]!));
      if (sent < parts[0]!.length) { parts[0] = parts[0]!.slice(sent); return; }
      parts.shift();
    }
  };
  const pass = (socket: Socket<any>, part: Uint8Array) => { waiting.set(socket, [...waiting.get(socket) ?? [], part]); flush(socket); };
  const later = (wire: Wire, ms: number, send: () => void) => setTimeout(function wait() {
    if (wire.closed || wire.dead) return;
    if (weather.mode === "ok") send(); else setTimeout(wait, 50);
  }, Math.max(0, ms));
  const handlers = {
    open(socket: Socket<Wire>) {
      const wire: Wire = socket.data = { queue: [], closed: false, dead: false, free: 0 };
      wires.add(socket);
      void Bun.connect({ hostname: "127.0.0.1", port: host(), socket: {
        open(up) { wire.up = up; for (const part of wire.queue.splice(0)) pass(up, part); },
        drain: flush,
        data(_, chunk) {
          for (let from = 0; from < chunk.length; from += 4_096) {
            const part = new Uint8Array(chunk.slice(from, from + 4_096));
            wire.free = Math.max(wire.free, Date.now() + weather.delay) + (weather.kbps ? part.length * 8 / weather.kbps : 0);
            later(wire, wire.free - Date.now(), () => pass(socket, part));
          }
        },
        close(up) { waiting.delete(up); later(wire, wire.free - Date.now() + 5, () => socket.end()); },
        error() { socket.end(); },
      } }).catch(() => socket.end());
    },
    data(socket: Socket<Wire>, chunk: Uint8Array) {
      const wire = socket.data, bytes = new Uint8Array(chunk), path = /^[A-Z]+ (\S+) HTTP/.exec(Buffer.from(bytes.slice(0, 2_000)).toString("latin1"))?.[1];
      if (path) paths.push(path);
      if (weather.mode === "starting") { if (path) { socket.write("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"); setTimeout(() => socket.end(), 20); } return; }
      later(wire, weather.delay, () => { if (wire.up) pass(wire.up, bytes); else wire.queue.push(bytes); });
    },
    drain: flush,
    close(socket: Socket<Wire>) { socket.data.closed = true; wires.delete(socket); waiting.delete(socket); socket.data.up?.end(); },
    error(socket: Socket<Wire>) { socket.data.closed = true; wires.delete(socket); waiting.delete(socket); },
  };
  const listen = (port: number) => Bun.listen<Wire>({ hostname: "127.0.0.1", port, socket: handlers });
  let listener: TCPSocketListener<Wire> | undefined = listen(0);
  const port = listener.port;
  return {
    origin: `http://127.0.0.1:${port}`, paths,
    set(next: Partial<Weather>) {
      Object.assign(weather, next);
      if (weather.mode === "refused" || weather.mode === "starting") this.drop();
      if (weather.mode === "refused") { listener?.stop(true); listener = undefined; } else listener ??= listen(port);
    },
    die() { for (const socket of wires) socket.data.dead = true; },
    /** The Host restarted: every connection to it ended. */
    drop() { for (const socket of wires) socket.terminate(); },
    stop() { listener?.stop(true); listener = undefined; },
  };
}

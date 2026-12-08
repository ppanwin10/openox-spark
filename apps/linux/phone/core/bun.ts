// The Bun global, as far as the phone core's paths use it.
import { native, b64 } from "./native";
import * as fs from "./node/fs-core";
import { Blob } from "./blob";
const names: Record<string, string> = { sha256: "SHA256", sha1: "SHA1", md5: "MD5", sha512: "SHA512" };
class CryptoHasher {
  #parts: Uint8Array[] = [];
  private readonly algorithm: string;
  private readonly key: string | Uint8Array | undefined;
  constructor(algorithm: string, key?: string | Uint8Array) { this.algorithm = algorithm; this.key = key; }
  update(data: unknown, encoding?: string) { this.#parts.push(typeof data === "string" ? Buffer.from(data, (encoding ?? "utf8") as BufferEncoding) : data instanceof Uint8Array ? data.slice() : new Uint8Array((data as ArrayBuffer).slice(0))); return this; }
  digest(encoding?: string) {
    const total = this.#parts.reduce((sum, part) => sum + part.length, 0), joined = new Uint8Array(total);
    let offset = 0; for (const part of this.#parts) { joined.set(part, offset); offset += part.length; }
    const name = names[this.algorithm.toLowerCase()] ?? this.algorithm.toUpperCase();
    const key = this.key === undefined ? undefined : typeof this.key === "string" ? Buffer.from(this.key) : this.key;
    const out = Buffer.from(b64.decode(key ? native.hmac(name, b64.encode(key), b64.encode(joined)) : native.hash(name, b64.encode(joined))));
    return encoding ? out.toString(encoding as BufferEncoding) : out;
  }
  static hash(algorithm: string, data: unknown, encoding?: string) { return new CryptoHasher(algorithm).update(data).digest(encoding); }
}
// Bun.file: a Blob read lazily from disk, so it works as a Response body as it does in Bun.
class BunFile extends Blob {
  readonly name: string;
  constructor(name: string) { super([], { type: name.endsWith(".json") ? "application/json" : name.endsWith(".js") ? "text/javascript" : name.endsWith(".html") ? "text/html" : name.endsWith(".svg") ? "image/svg+xml" : "" }); this.name = name; }
  #bytes() { return new Uint8Array(fs.readFileSync(this.name) as Buffer); }
  override get size() { try { return fs.statSync(this.name)!.size; } catch { return 0; } }
  async exists() { return fs.existsSync(this.name); }
  override async bytes() { return this.#bytes(); }
  override async arrayBuffer() { const data = this.#bytes(); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer; }
  override async text() { return new TextDecoder().decode(this.#bytes()); }
  async json() { return JSON.parse(await this.text()); }
  override stream() { const data = () => this.#bytes(); return new ReadableStream({ start(controller) { controller.enqueue(data()); controller.close(); } }) as never; }
  override slice(start = 0, end?: number, type = "") { return new Blob([this.#bytes().slice(start, end)], { type }); }
}
const file = (path: string | URL) => new BunFile(path instanceof URL ? decodeURIComponent(path.pathname) : String(path));
const refuse = (name: string) => () => { throw new Error(`Bun.${name} isn't available in the phone core`); };
export const Bun = {
  version: "phone", revision: "phone", env: (globalThis as unknown as { process: { env: Record<string, string> } }).process.env,
  CryptoHasher, file,
  write: async (path: string, data: unknown) => { fs.writeFileSync(path, typeof data === "string" ? data : data instanceof Uint8Array ? data : new Uint8Array(await (data as Blob).arrayBuffer())); return 0; },
  sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  concatArrayBuffers: (buffers: (ArrayBuffer | Uint8Array)[]) => { const views = buffers.map(buffer => buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)); const out = new Uint8Array(views.reduce((sum, view) => sum + view.length, 0)); let offset = 0; for (const view of views) { out.set(view, offset); offset += view.length; } return out.buffer; },
  which: () => null, spawn: refuse("spawn"), spawnSync: refuse("spawnSync"), serve: refuse("serve"), build: refuse("build"),
  gzipSync: (data: Uint8Array) => data, hash: (data: unknown) => Number(BigInt("0x" + new CryptoHasher("sha256").update(data).digest("hex").slice(0, 12))),
  nanoseconds: () => Math.floor(performance.now() * 1e6), stringWidth: (text: string) => text.length,
  markdown: { html: (text: string) => `<pre>${text.replace(/[&<>]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]!)}</pre>` },
  Image: class { constructor() { throw new Error("Bun.Image isn't available in the phone core yet"); } },
  inspect: (value: unknown) => { try { return JSON.stringify(value); } catch { return String(value); } },
  deepEquals: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b),
};
(globalThis as unknown as { Bun: typeof Bun }).Bun = Bun;

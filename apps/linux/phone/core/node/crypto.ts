import { native, b64 } from "../native";
const bytesOf = (data: unknown, encoding?: string) => typeof data === "string" ? Buffer.from(data, (encoding ?? "utf8") as BufferEncoding) : data instanceof Uint8Array ? data : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer);
const names: Record<string, string> = { sha256: "SHA256", sha1: "SHA1", md5: "MD5", sha512: "SHA512", sha384: "SHA384" };
class Hash {
  #parts: Uint8Array[] = [];
  private readonly algorithm: string;
  private readonly key: Uint8Array | undefined;
  constructor(algorithm: string, key?: Uint8Array) { this.algorithm = algorithm; this.key = key; if (!names[algorithm.toLowerCase()]) throw new Error(`Unsupported hash ${algorithm}`); }
  update(data: unknown, encoding?: string) { this.#parts.push(bytesOf(data, encoding).slice()); return this; }
  digest(encoding?: string) {
    const total = this.#parts.reduce((sum, part) => sum + part.length, 0), joined = new Uint8Array(total);
    let offset = 0; for (const part of this.#parts) { joined.set(part, offset); offset += part.length; }
    const name = names[this.algorithm.toLowerCase()]!;
    const out = Buffer.from(b64.decode(this.key ? native.hmac(name, b64.encode(this.key), b64.encode(joined)) : native.hash(name, b64.encode(joined))));
    return encoding ? out.toString(encoding as BufferEncoding) : out;
  }
  copy() { const copy = new Hash(this.algorithm, this.key); for (const part of this.#parts) copy.update(part); return copy; }
}
export const createHash = (algorithm: string) => new Hash(algorithm);
export const createHmac = (algorithm: string, key: unknown) => new Hash(algorithm, bytesOf(key));
export const randomBytes = (size: number) => Buffer.from(b64.decode(native.random(size)));
export const randomUUID = () => crypto.randomUUID();
export const getRandomValues = <T extends ArrayBufferView>(array: T) => crypto.getRandomValues(array);
export const randomInt = (min: number, max?: number) => { const [low, high] = max === undefined ? [0, min] : [min, max]; const value = new Uint32Array(1); crypto.getRandomValues(value); return low + (value[0]! % (high - low)); };
export function timingSafeEqual(a: Uint8Array, b: Uint8Array) { if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length"); let diff = 0; for (let index = 0; index < a.length; index += 1) diff |= a[index]! ^ b[index]!; return diff === 0; }
export const webcrypto = globalThis.crypto;
export const createPrivateKey = () => { throw new Error("createPrivateKey isn't available in the phone core"); };
// The Host's native push (decision 0086) encrypts with it; the phone core never turns native push on.
export const createCipheriv = () => { throw new Error("createCipheriv isn't available in the phone core"); };
export class X509Certificate { constructor() { throw new Error("X509Certificate isn't available in the phone core"); } }
export default { createHash, createHmac, randomBytes, randomUUID, getRandomValues, randomInt, timingSafeEqual, webcrypto, createPrivateKey, createCipheriv, X509Certificate };

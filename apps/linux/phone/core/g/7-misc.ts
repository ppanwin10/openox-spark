import structuredClone from "@ungap/structured-clone";
import { native, b64 } from "../native";
const scope = globalThis as unknown as Record<string, unknown>;
scope.structuredClone = (value: unknown) => structuredClone(value as never, { lossy: false } as never);
const randomBytes = (count: number) => b64.decode(native.random(count));
scope.crypto = {
  getRandomValues<T extends ArrayBufferView>(array: T) { new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(randomBytes(array.byteLength)); return array; },
  randomUUID() { const bytes = randomBytes(16); bytes[6] = (bytes[6]! & 0x0f) | 0x40; bytes[8] = (bytes[8]! & 0x3f) | 0x80; const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join(""); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`; },
  subtle: {
    // P-256 keys only (the Host's Web Push keys are made at start); signing and key agreement aren't in the phone core.
    async generateKey(algorithm: { name: string; namedCurve?: string }, extractable: boolean, usages: string[]) {
      if (algorithm.namedCurve !== "P-256") throw new Error(`generateKey ${algorithm.name} isn't available in the phone core`);
      const jwk = JSON.parse(native.ecGenerate()) as { d: string; x: string; y: string };
      const base = { algorithm: { name: algorithm.name, namedCurve: "P-256" }, extractable, usages, jwk };
      return { privateKey: { ...base, type: "private" }, publicKey: { ...base, type: "public", jwk: { x: jwk.x, y: jwk.y } } };
    },
    async exportKey(format: string, key: { type: string; usages: string[]; jwk: { d?: string; x: string; y: string } }) {
      const bytes = (text: string) => b64.decode(text.replace(/-/g, "+").replace(/_/g, "/"));
      if (format === "raw" && key.type === "public") { const out = new Uint8Array(65); out[0] = 4; out.set(bytes(key.jwk.x), 1); out.set(bytes(key.jwk.y), 33); return out.buffer; }
      if (format === "jwk") return { kty: "EC", crv: "P-256", ...key.jwk, ext: true, key_ops: key.usages };
      throw new Error(`exportKey ${format} isn't available in the phone core`);
    },
    async importKey() { throw new Error("importKey isn't available in the phone core"); },
    async sign() { throw new Error("sign isn't available in the phone core"); },
    async digest(algorithm: string | { name: string }, data: ArrayBuffer | ArrayBufferView) {
    const name = (typeof algorithm === "string" ? algorithm : algorithm.name).toUpperCase().replace("-", "");
    const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return b64.decode(native.hash(name, b64.encode(view))).buffer;
  } },
};
scope.navigator = { userAgent: "OpenOx phone core", language: "en-US", languages: ["en-US"], hardwareConcurrency: 1, onLine: true };

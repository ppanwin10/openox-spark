import { deflateSync, inflateSync, gzipSync, gunzipSync } from "fflate";
const table = (() => { const out = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; out[n] = c >>> 0; } return out; })();
export function crc32(data: Uint8Array | string, value = 0) { const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data; let crc = (value ^ -1) >>> 0; for (let index = 0; index < bytes.length; index += 1) crc = (crc >>> 8) ^ table[(crc ^ bytes[index]!) & 0xff]!; return (crc ^ -1) >>> 0; }
const callback = <T>(work: () => T, done: (error: Error | null, result?: T) => void) => { queueMicrotask(() => { try { done(null, work()); } catch (error) { done(error as Error); } }); };
export const deflateRawSync = (data: Uint8Array) => Buffer.from(deflateSync(data));
export const inflateRawSync = (data: Uint8Array) => Buffer.from(inflateSync(data));
export const gzipSyncNode = (data: Uint8Array) => Buffer.from(gzipSync(data));
export const gunzipSyncNode = (data: Uint8Array) => Buffer.from(gunzipSync(data));
export const deflateRaw = (data: Uint8Array, done: (error: Error | null, result?: Buffer) => void) => callback(() => deflateRawSync(data), done);
export const inflateRaw = (data: Uint8Array, done: (error: Error | null, result?: Buffer) => void) => callback(() => inflateRawSync(data), done);
export { gzipSyncNode as gzipSync, gunzipSyncNode as gunzipSync };
export const constants = {};
export default { crc32, deflateRaw, inflateRaw, deflateRawSync, inflateRawSync, gzipSync: gzipSyncNode, gunzipSync: gunzipSyncNode, constants };

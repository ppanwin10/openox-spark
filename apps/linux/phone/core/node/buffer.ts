export { Buffer } from "buffer";
export const isUtf8 = (input: Uint8Array) => { try { new TextDecoder("utf-8", { fatal: true }).decode(input); return true; } catch { return false; } };
export const constants = { MAX_LENGTH: 2 ** 31 - 1 };

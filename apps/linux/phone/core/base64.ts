// Base64 for This iPhone's core (JavaScriptCore has no atob or btoa). Built from typed arrays, so the text is flat (see text.ts).
import { fromCodes } from "./text";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const codes = new Uint8Array(64);
for (let index = 0; index < 64; index += 1) codes[index] = alphabet.charCodeAt(index);
const lookup = new Uint8Array(256).fill(255);
for (let index = 0; index < 64; index += 1) lookup[codes[index]!] = index;
lookup["-".charCodeAt(0)] = 62; lookup["_".charCodeAt(0)] = 63;
// "=" and ASCII whitespace are skipped.
const skipped = new Set([61, 9, 10, 12, 13, 32]);

export function encodeBase64(bytes: Uint8Array) {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let at = 0;
  for (let index = 0; index < bytes.length; index += 3) {
    const left = bytes.length - index;
    const triple = (bytes[index]! << 16) | ((left > 1 ? bytes[index + 1]! : 0) << 8) | (left > 2 ? bytes[index + 2]! : 0);
    out[at++] = codes[(triple >> 18) & 63]!; out[at++] = codes[(triple >> 12) & 63]!;
    out[at++] = left > 1 ? codes[(triple >> 6) & 63]! : 61; out[at++] = left > 2 ? codes[triple & 63]! : 61;
  }
  return fromCodes(out);
}

/** The bytes, in an array of their own (callers may take its `buffer`). */
export function decodeBase64(text: string) {
  const source = String(text), out = new Uint8Array(Math.floor(source.length * 3 / 4) + 3);
  let buffer = 0, bits = 0, at = 0;
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (skipped.has(code)) continue;
    const value = code < 256 ? lookup[code]! : 255;
    if (value === 255) throw new Error("atob: invalid character");
    buffer = ((buffer << 6) | value) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (buffer >> bits) & 255; }
  }
  return at === out.length ? out : out.slice(0, at);
}

export function btoa(binary: string) {
  const text = String(binary), bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code > 255) throw new Error("btoa: character out of range");
    bytes[index] = code;
  }
  return encodeBase64(bytes);
}

export const atob = (text: string) => fromCodes(decodeBase64(text));

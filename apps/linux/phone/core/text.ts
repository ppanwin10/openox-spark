// Text for This iPhone's core. JavaScriptCore keeps text built by `out += …` in a loop as a rope as deep as the loop, and flattening a deep one when it
// reached the app crashed it (a dispatch queue's thread has a small stack). So text is built here from typed arrays, a chunk at a time, joined once; this
// UTF-8 encoder and decoder also run far faster than the general one without a JIT.

/** Text from UTF-16 code units (or Latin-1 bytes), flat. */
export function fromCodes(codes: Uint8Array | Uint16Array) {
  const chunk = 0x2000;
  if (codes.length <= chunk) return String.fromCharCode.apply(null, codes as unknown as number[]);
  const parts: string[] = [];
  for (let index = 0; index < codes.length; index += chunk) parts.push(String.fromCharCode.apply(null, codes.subarray(index, index + chunk) as unknown as number[]));
  return parts.join("");
}

const utf8Labels = new Set(["utf-8", "utf8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8"]);
export const isUTF8 = (label: unknown) => utf8Labels.has(String(label ?? "utf-8").trim().toLowerCase());

/** The UTF-8 bytes of a code point at `index` in `text`, written at `at`; returns [units read, bytes written]. Lone surrogates become U+FFFD. */
function put(text: string, index: number, out: Uint8Array, at: number): [number, number] {
  let code = text.charCodeAt(index), read = 1;
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      const point = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      out[at] = 0xf0 | (point >> 18); out[at + 1] = 0x80 | ((point >> 12) & 63); out[at + 2] = 0x80 | ((point >> 6) & 63); out[at + 3] = 0x80 | (point & 63);
      return [2, 4];
    }
  }
  if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
  if (code < 0x80) { out[at] = code; return [read, 1]; }
  if (code < 0x800) { out[at] = 0xc0 | (code >> 6); out[at + 1] = 0x80 | (code & 63); return [read, 2]; }
  out[at] = 0xe0 | (code >> 12); out[at + 1] = 0x80 | ((code >> 6) & 63); out[at + 2] = 0x80 | (code & 63);
  return [read, 3];
}
const sizeOf = (text: string, index: number) => {
  const code = text.charCodeAt(index);
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) { const next = text.charCodeAt(index + 1); if (next >= 0xdc00 && next <= 0xdfff) return 4; }
  return 3;
};

export class TextEncoder {
  get encoding() { return "utf-8"; }
  encode(input: unknown = "") {
    const text = String(input), out = new Uint8Array(text.length * 3);
    let at = 0;
    for (let index = 0; index < text.length;) {
      if (text.charCodeAt(index) < 0x80) { out[at++] = text.charCodeAt(index++); continue; }
      const [read, written] = put(text, index, out, at);
      index += read; at += written;
    }
    return out.slice(0, at);
  }
  /** Whole characters only, as the standard says: what fits in `destination`. */
  encodeInto(input: unknown, destination: Uint8Array) {
    const text = String(input);
    let read = 0, written = 0;
    while (read < text.length) {
      const size = sizeOf(text, read);
      if (written + size > destination.length) break;
      const [units, bytes] = put(text, read, destination, written);
      read += units; written += bytes;
    }
    return { read, written };
  }
}

type Decoding = { fatal?: boolean; ignoreBOM?: boolean };
type Fallback = new (label?: string, options?: Decoding) => { decode(input?: ArrayBufferView | ArrayBuffer, options?: { stream?: boolean }): string };
let fallback: Fallback | undefined;
/** Encodings other than UTF-8 go to the general decoder. */
export function setFallbackDecoder(decoder: Fallback) { fallback = decoder; }

export class TextDecoder {
  readonly fatal: boolean = false;
  readonly ignoreBOM: boolean = false;
  private pending = new Uint8Array(0);
  private started = false;
  constructor(label: string = "utf-8", options: Decoding = {}) {
    if (!isUTF8(label)) {
      if (!fallback) throw new RangeError(`The "${label}" encoding is not supported.`);
      return new fallback(label, options) as unknown as TextDecoder;
    }
    this.fatal = options.fatal === true;
    this.ignoreBOM = options.ignoreBOM === true;
  }
  get encoding() { return "utf-8"; }

  decode(input?: ArrayBufferView | ArrayBuffer | null, options: { stream?: boolean } = {}) {
    const stream = options.stream === true;
    let bytes = input == null ? new Uint8Array(0) : input instanceof ArrayBuffer ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (this.pending.length) {
      const joined = new Uint8Array(this.pending.length + bytes.length);
      joined.set(this.pending); joined.set(bytes, this.pending.length);
      bytes = joined; this.pending = new Uint8Array(0);
    }
    // Each byte gives at most one UTF-16 unit, a 4-byte sequence two.
    const out = new Uint16Array(bytes.length + 1), end = bytes.length;
    let at = 0, index = 0;
    const failed = () => { if (this.fatal) { this.reset(); throw new TypeError("The encoded data was not valid UTF-8."); } out[at++] = 0xfffd; };
    while (index < end) {
      const lead = bytes[index]!;
      if (lead < 0x80) { out[at++] = lead; index++; continue; }
      let need: number, point: number, lower = 0x80, upper = 0xbf;
      if (lead >= 0xc2 && lead <= 0xdf) { need = 1; point = lead & 0x1f; }
      else if (lead >= 0xe0 && lead <= 0xef) { need = 2; point = lead & 0x0f; if (lead === 0xe0) lower = 0xa0; else if (lead === 0xed) upper = 0x9f; }
      else if (lead >= 0xf0 && lead <= 0xf4) { need = 3; point = lead & 0x07; if (lead === 0xf0) lower = 0x90; else if (lead === 0xf4) upper = 0x8f; }
      else { failed(); index++; continue; }
      let seen = 1, complete = true;
      for (; seen <= need; seen++) {
        if (index + seen >= end) { complete = false; break; }
        const next = bytes[index + seen]!;
        if (next < lower || next > upper) break;
        lower = 0x80; upper = 0xbf;
        point = (point << 6) | (next & 0x3f);
      }
      if (!complete) {
        // The sequence goes on in the next part, or (at the end) it's cut short.
        if (stream) { this.pending = bytes.slice(index); index = end; break; }
        failed(); index = end; break;
      }
      if (seen <= need) { failed(); index += seen; continue; }
      if (point >= 0x10000) { point -= 0x10000; out[at++] = 0xd800 + (point >> 10); out[at++] = 0xdc00 + (point & 0x3ff); }
      else out[at++] = point;
      index += need + 1;
    }
    let start = 0;
    if (!this.started && at > 0) { this.started = true; if (!this.ignoreBOM && out[0] === 0xfeff) start = 1; }
    if (!stream) this.reset();
    return fromCodes(out.subarray(start, at));
  }

  private reset() { this.pending = new Uint8Array(0); this.started = false; }
}

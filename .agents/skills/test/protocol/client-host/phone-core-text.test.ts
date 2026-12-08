import { jscDescribe as jsc } from "bun:jsc";
import { expect, test } from "bun:test";
import { atob, btoa, decodeBase64, encodeBase64 } from "../../../../../apps/linux/phone/core/base64";
import { TextDecoder, TextEncoder, fromCodes } from "../../../../../apps/linux/phone/core/text";

// Decision 0082: This iPhone's core builds text flat. JavaScriptCore keeps text built by `out += …` in a loop as a rope as deep as the loop, and the iPhone
// app crashed flattening one (a model request's base64 body, a decoded reply) when it reached Swift.
const rope = (value: string) => jsc(value).includes("(rope)");
const random = (length: number, seed: number) => {
  const bytes = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index++) { state = (state * 1103515245 + 12345) & 0x7fffffff; bytes[index] = state >> 16; }
  return bytes;
};
const samples = ["", "Hello", "Done.", "好的，收到了。", "emoji 🙂👍🏽 and 𝄞", "mixed é ß ü ñ ç — “quotes”", "\uFEFFwith a BOM", "lone \uD800 and \uDC00 surrogates",
  "a".repeat(70_000), "中文".repeat(40_000)];

test("Phone core text (decision 0082): UTF-8 matches the standard encoder and decoder, whole and streamed, valid or not", () => {
  const encoder = new TextEncoder(), standardEncoder = new globalThis.TextEncoder();
  for (const sample of samples) {
    expect(encoder.encode(sample)).toEqual(standardEncoder.encode(sample));
    const bytes = standardEncoder.encode(sample);
    expect(new TextDecoder().decode(bytes)).toBe(new globalThis.TextDecoder().decode(bytes));
    expect(new TextDecoder("utf8", { ignoreBOM: true }).decode(bytes)).toBe(new globalThis.TextDecoder("utf8", { ignoreBOM: true }).decode(bytes));
  }
  // Random bytes are mostly invalid UTF-8: the same replacement characters, in the same places; split anywhere when streamed.
  for (let seed = 1; seed <= 60; seed++) {
    const bytes = random(1 + seed * 37, seed), ours = new TextDecoder(), standard = new globalThis.TextDecoder();
    expect(ours.decode(bytes)).toBe(standard.decode(bytes));
    const cut = [0, seed % 3 + 1, Math.floor(bytes.length / 2), bytes.length - 1, bytes.length].sort((a, b) => a - b);
    let streamed = "", expected = "";
    for (let part = 0; part < cut.length - 1; part++) {
      streamed += ours.decode(bytes.subarray(cut[part], cut[part + 1]), { stream: true });
      expected += standard.decode(bytes.subarray(cut[part], cut[part + 1]), { stream: true });
    }
    expect(streamed + ours.decode()).toBe(expected + standard.decode());
  }
  // A character split between two parts, then a stream cut short.
  const decoder = new TextDecoder(), euro = new Uint8Array([0xe2, 0x82, 0xac]);
  expect(decoder.decode(euro.subarray(0, 1), { stream: true }) + decoder.decode(euro.subarray(1), { stream: true }) + decoder.decode()).toBe("€");
  expect(decoder.decode(euro.subarray(0, 2))).toBe("\uFFFD");
  expect(() => new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([0xc3, 0x28]))).toThrow(TypeError);
  for (const size of [0, 1, 2, 3, 4, 5, 9]) {
    const ours = new Uint8Array(size), standard = new Uint8Array(size);
    expect(new TextEncoder().encodeInto("a€🙂b", ours)).toEqual(new globalThis.TextEncoder().encodeInto("a€🙂b", standard));
    expect(ours).toEqual(standard);
  }
});

test("Phone core text (decision 0082): base64 matches Node's, in standard and URL form, and its bytes have an exact buffer", () => {
  for (let length = 0; length < 70; length++) {
    const bytes = random(length, length + 7), standard = Buffer.from(bytes).toString("base64");
    expect(encodeBase64(bytes)).toBe(standard);
    expect(decodeBase64(standard)).toEqual(bytes);
    expect(decodeBase64(Buffer.from(bytes).toString("base64url"))).toEqual(bytes);
    expect(decodeBase64(standard).buffer.byteLength).toBe(length);
    const binary = String.fromCharCode(...bytes);
    expect(btoa(binary)).toBe(globalThis.btoa(binary));
    expect(atob(standard)).toBe(globalThis.atob(standard));
  }
  expect(decodeBase64("SGVs\nbG8=\r\n")).toEqual(new TextEncoder().encode("Hello"));
  expect(() => decodeBase64("SGVs*bG8=")).toThrow();
  expect(() => btoa("中")).toThrow();
});

test("Phone core text (decision 0082): long text is built flat, not as a rope", () => {
  const bytes = random(300_000, 3), text = "中文 and English ".repeat(20_000);
  for (const value of [encodeBase64(bytes), atob(encodeBase64(bytes)), btoa(String.fromCharCode(...bytes.subarray(0, 60_000))),
    new TextDecoder().decode(new globalThis.TextEncoder().encode(text)), fromCodes(new Uint16Array(50_000).fill(0x4e2d))]) {
    expect({ length: value.length, rope: rope(value) }).toEqual({ length: value.length, rope: false });
  }
  expect(new TextDecoder().decode(new globalThis.TextEncoder().encode(text))).toBe(text);
});

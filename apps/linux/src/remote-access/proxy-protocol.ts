const signature = Buffer.from("0d0a0d0a000d0a515549540a", "hex");
const longest = 536;

export type Proxied = { address: string; port: number; length: number };

const group = (data: Buffer, at: number) => Array.from({ length: 8 }, (_, index) => data.readUInt16BE(at + index * 2).toString(16)).join(":");

/** Decision 0084: the one PROXY protocol v2 header a tunnel puts in front of a connection. Anything that is not exactly a PROXY command over TCP is "invalid". */
export function readProxyV2(data: Buffer): Proxied | "short" | "invalid" {
  const seen = Math.min(data.length, signature.length);
  if (!data.subarray(0, seen).equals(signature.subarray(0, seen))) return "invalid";
  if (data.length < 16) return "short";
  if (data[12] !== 0x21) return "invalid";
  const family = data[13], size = data.readUInt16BE(14);
  if (size > longest) return "invalid";
  const needed = family === 0x11 ? 12 : family === 0x21 ? 36 : 0;
  if (!needed || size < needed) return "invalid";
  if (data.length < 16 + size) return "short";
  if (family === 0x11) return { address: `${data[16]}.${data[17]}.${data[18]}.${data[19]}`, port: data.readUInt16BE(24), length: 16 + size };
  return { address: group(data, 16), port: data.readUInt16BE(48), length: 16 + size };
}

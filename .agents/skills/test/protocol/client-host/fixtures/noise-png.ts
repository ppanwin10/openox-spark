import { deflateSync } from "node:zlib";

export function noisePNG(width: number, height: number, seed: number) {
  const row = width * 3 + 1, raw = Buffer.alloc(row * height);
  let state = seed >>> 0;
  for (let at = 0; at < raw.length; at++) if (at % row) { state = (Math.imul(state, 1103515245) + 12345) >>> 0; raw[at] = state >>> 24; }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "latin1");
    tail.writeUInt32BE(Bun.hash.crc32(Buffer.concat([head.subarray(4), data])) >>> 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

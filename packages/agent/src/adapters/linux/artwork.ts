import type { FileRecord } from "../../profile/file-record";
import { OxError } from "./functions";

export const artworkPath = /\.(?:svg|png|jpe?g|webp|gif)$/i;
export const artworkByteLimit = 2 * 1024 * 1024;
export type ReadArtwork = (record: FileRecord) => Promise<Uint8Array>;
const pixelLimit = 16_000_000;
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
const invalid = () => new OxError("invalid_argument", "Artwork was not changed. Choose a complete image up to 2 MiB and 16 megapixels.");

export async function artworkThumbnail(bytes: Buffer, kind: "space" | "portrait") {
  if (!bytes.length || bytes.length > artworkByteLimit) throw invalid();
  const { default: sharp } = await import("sharp");
  try {
    const image = sharp(bytes, { failOn: "warning", limitInputPixels: pixelLimit });
    if (kind === "portrait") {
      if ((await image.metadata()).format !== "svg") throw invalid();
      return await image.resize(384, 384, { fit: "cover" }).png().toBuffer();
    }
    return await image.rotate()
      .resize(96, 96, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  } catch (cause) {
    if (cause instanceof OxError) throw cause;
    throw Object.assign(new OxError("unavailable", kind === "portrait" ? "The Agent portrait cannot be displayed." : "The Space icon cannot be displayed."), { cause });
  }
}

export async function validateArtwork(path: string, record: FileRecord, read: ReadArtwork) {
  if (!artworkPath.test(path) || !record.size || record.size > artworkByteLimit) throw invalid();
  const expected = path.toLowerCase().split(".").pop()!.replace(/^jpg$/, "jpeg");
  const bytes = Buffer.from(await read(record));
  try { await decodeImage(bytes, expected, pixelLimit); }
  catch (cause) { throw Object.assign(invalid(), { cause }); }
}

export async function decodeImage(bytes: Buffer, expected: string, limitInputPixels?: number) {
  // Some decoders render all available pixels even when the container's end is missing.
  if ((expected === "png" && !bytes.subarray(-12).equals(pngEnd))
    || (expected === "gif" && bytes.at(-1) !== 0x3b)
    || (expected === "webp" && (bytes.length < 12 || bytes.readUInt32LE(4) + 8 !== bytes.length))) throw new Error("Incomplete image");

  const { default: sharp } = await import("sharp");
  const image = sharp(bytes, { animated: true, failOn: "warning", limitInputPixels });
  const { format, width, height } = await image.metadata();
  if (format !== expected || !width || !height || limitInputPixels && width * height > limitInputPixels) throw new Error("Invalid image");
  await image.stats(); // Force a full decode; metadata alone accepts incomplete pixel data.
}

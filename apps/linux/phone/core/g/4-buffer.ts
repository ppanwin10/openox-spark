import { Buffer } from "buffer";
import { process } from "../node/process";
// Node's base64url, which the npm buffer package doesn't have.
const toBase64 = (text: string) => text.replace(/-/g, "+").replace(/_/g, "/");
const fromBase64 = (text: string) => text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const toString = Buffer.prototype.toString;
Buffer.prototype.toString = function (this: Buffer, encoding?: string, start?: number, end?: number) {
  return encoding === "base64url" ? fromBase64(toString.call(this, "base64", start, end)) : toString.call(this, encoding as never, start, end);
} as typeof Buffer.prototype.toString;
const from = Buffer.from;
Buffer.from = function (value: unknown, encoding?: unknown, length?: unknown) {
  if (typeof value === "string" && encoding === "base64url") return (from as (text: string, encoding: string) => Buffer).call(Buffer, toBase64(value), "base64");
  return (from as (...args: unknown[]) => Buffer).call(Buffer, value, encoding, length);
} as typeof Buffer.from;
const byteLength = Buffer.byteLength;
Buffer.byteLength = ((value: string, encoding?: string) => encoding === "base64url" ? byteLength(toBase64(value), "base64") : byteLength(value as never, encoding as never)) as typeof Buffer.byteLength;
const isEncoding = Buffer.isEncoding;
Buffer.isEncoding = ((encoding: string) => encoding === "base64url" || isEncoding(encoding)) as typeof Buffer.isEncoding;
Object.assign(globalThis, { Buffer, process });

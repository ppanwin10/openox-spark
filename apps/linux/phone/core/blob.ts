import { ReadableStream } from "web-streams-polyfill";
const encoder = () => new TextEncoder();
export const bytesOf = async (part: unknown): Promise<Uint8Array> => {
  if (part instanceof Uint8Array) return part;
  if (part instanceof ArrayBuffer) return new Uint8Array(part);
  if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
  if (part instanceof Blob) return new Uint8Array(await part.arrayBuffer());
  return encoder().encode(String(part));
};
export class Blob {
  #parts: Uint8Array[] = [];
  readonly type: string;
  constructor(parts: unknown[] = [], options: { type?: string } = {}) {
    this.type = (options.type ?? "").toLowerCase();
    for (const part of parts) {
      if (part instanceof Blob) this.#parts.push(...part.#parts);
      else if (part instanceof Uint8Array) this.#parts.push(part.slice());
      else if (part instanceof ArrayBuffer) this.#parts.push(new Uint8Array(part.slice(0)));
      else if (ArrayBuffer.isView(part)) this.#parts.push(new Uint8Array(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)));
      else this.#parts.push(encoder().encode(String(part)));
    }
  }
  get size() { return this.#parts.reduce((total, part) => total + part.length, 0); }
  #joined() { const out = new Uint8Array(this.size); let offset = 0; for (const part of this.#parts) { out.set(part, offset); offset += part.length; } return out; }
  async bytes() { return this.#joined(); }
  async arrayBuffer() { const bytes = this.#joined(); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); }
  async text() { return new TextDecoder().decode(this.#joined()); }
  slice(start = 0, end = this.size, type = "") { return new Blob([this.#joined().slice(start, end)], { type }); }
  stream() { const bytes = this.#joined(); return new ReadableStream({ start(controller) { if (bytes.length) controller.enqueue(bytes); controller.close(); } }); }
  get [Symbol.toStringTag]() { return "Blob"; }
}
export class File extends Blob {
  readonly name: string; readonly lastModified: number;
  constructor(parts: unknown[], name: string, options: { type?: string; lastModified?: number } = {}) { super(parts, options); this.name = String(name); this.lastModified = options.lastModified ?? Date.now(); }
  get [Symbol.toStringTag]() { return "File"; }
}
export class FormData {
  #entries: [string, string | File][] = [];
  append(name: string, value: unknown, filename?: string) { this.#entries.push([String(name), this.#value(value, filename)]); }
  set(name: string, value: unknown, filename?: string) { this.delete(name); this.append(name, value, filename); }
  #value(value: unknown, filename?: string) { return value instanceof Blob ? (value instanceof File && filename === undefined ? value : new File([value], filename ?? (value instanceof File ? value.name : "blob"), { type: value.type })) : String(value); }
  get(name: string) { return this.#entries.find(entry => entry[0] === name)?.[1] ?? null; }
  getAll(name: string) { return this.#entries.filter(entry => entry[0] === name).map(entry => entry[1]); }
  has(name: string) { return this.#entries.some(entry => entry[0] === name); }
  delete(name: string) { this.#entries = this.#entries.filter(entry => entry[0] !== name); }
  forEach(callback: (value: string | File, key: string, parent: FormData) => void) { for (const [key, value] of this.#entries) callback(value, key, this); }
  *entries() { yield* this.#entries; }
  *keys() { for (const [key] of this.#entries) yield key; }
  *values() { for (const [, value] of this.#entries) yield value; }
  [Symbol.iterator]() { return this.entries(); }
}

// A minimal Fetch API for JavaScriptCore: Headers, Request and Response with stream bodies, and fetch over the native bridge.
import { ReadableStream } from "web-streams-polyfill";
import { native, b64 } from "./native";
import { Blob, File, FormData, bytesOf } from "./blob";

export class Headers {
  #map = new Map<string, { name: string; values: string[] }>();
  constructor(init?: unknown) {
    if (!init) return;
    if (init instanceof Headers) { for (const [name, value] of init) this.append(name, value); return; }
    if (Array.isArray(init) || typeof (init as Iterable<unknown>)[Symbol.iterator] === "function") { for (const [name, value] of init as Iterable<[string, string]>) this.append(name, value); return; }
    for (const [name, value] of Object.entries(init as Record<string, string>)) this.append(name, value);
  }
  append(name: string, value: string) { const key = String(name).toLowerCase(), entry = this.#map.get(key); if (entry) entry.values.push(String(value)); else this.#map.set(key, { name: key, values: [String(value)] }); }
  set(name: string, value: string) { this.#map.set(String(name).toLowerCase(), { name: String(name).toLowerCase(), values: [String(value)] }); }
  get(name: string) { const entry = this.#map.get(String(name).toLowerCase()); return entry ? entry.values.join(", ") : null; }
  getSetCookie() { return this.#map.get("set-cookie")?.values.slice() ?? []; }
  has(name: string) { return this.#map.has(String(name).toLowerCase()); }
  delete(name: string) { this.#map.delete(String(name).toLowerCase()); }
  forEach(callback: (value: string, key: string, parent: Headers) => void) { for (const [key, value] of this) callback(value, key, this); }
  *entries(): IterableIterator<[string, string]> { for (const key of [...this.#map.keys()].sort()) yield [key, this.get(key)!]; }
  *keys() { for (const [key] of this.entries()) yield key; }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
}

type BodySource = null | string | Uint8Array | Blob | FormData | URLSearchParams | ReadableStream<Uint8Array>;
const encoder = new TextEncoder();
async function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(), parts: Uint8Array[] = [];
  let total = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; const chunk = typeof value === "string" ? encoder.encode(value) : value; parts.push(chunk); total += chunk.length; }
  const out = new Uint8Array(total); let offset = 0; for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
function multipart(form: FormData) {
  const boundary = `----oxphone${Math.random().toString(16).slice(2)}`, parts: unknown[] = [];
  for (const [name, value] of form) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"`);
    if (value instanceof File) parts.push(`; filename="${value.name}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`, value, "\r\n");
    else parts.push(`\r\n\r\n${value}\r\n`);
  }
  parts.push(`--${boundary}--\r\n`);
  return { blob: new Blob(parts), type: `multipart/form-data; boundary=${boundary}` };
}
function parseMultipart(bytes: Uint8Array, type: string) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
  if (!boundary) throw new TypeError("Missing multipart boundary");
  const marker = encoder.encode(`--${boundary[1] ?? boundary[2]}`), form = new FormData();
  const find = (from: number, needle: Uint8Array) => { outer: for (let index = from; index <= bytes.length - needle.length; index += 1) { for (let inner = 0; inner < needle.length; inner += 1) if (bytes[index + inner] !== needle[inner]) continue outer; return index; } return -1; };
  const crlf2 = encoder.encode("\r\n\r\n");
  let start = find(0, marker);
  while (start >= 0) {
    const headStart = start + marker.length;
    if (bytes[headStart] === 45 && bytes[headStart + 1] === 45) break;
    const headEnd = find(headStart, crlf2);
    if (headEnd < 0) break;
    const head = new TextDecoder().decode(bytes.subarray(headStart + 2, headEnd));
    const next = find(headEnd + 4, marker);
    if (next < 0) break;
    const content = bytes.subarray(headEnd + 4, next - 2);
    const name = /name="([^"]*)"/i.exec(head)?.[1] ?? "", filename = /filename="([^"]*)"/i.exec(head)?.[1], contentType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1] ?? "";
    if (filename !== undefined) form.append(name, new File([content.slice()], filename, { type: contentType })); else form.append(name, new TextDecoder().decode(content));
    start = next;
  }
  return form;
}
abstract class Body {
  #source: BodySource; #stream: ReadableStream<Uint8Array> | null = null; #used = false;
  abstract headers: Headers;
  constructor(source: unknown, headers: Headers) {
    let body: BodySource = null;
    if (source === null || source === undefined) body = null;
    else if (typeof source === "string") { body = source; if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8"); }
    else if (source instanceof URLSearchParams) { body = source; if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8"); }
    else if (source instanceof FormData) { const encoded = multipart(source); body = encoded.blob; if (!headers.has("content-type")) headers.set("content-type", encoded.type); }
    else if (source instanceof Blob) { body = source; if (source.type && !headers.has("content-type")) headers.set("content-type", source.type); }
    else if (source instanceof ArrayBuffer) body = new Uint8Array(source.slice(0));
    else if (ArrayBuffer.isView(source)) body = new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
    else if (typeof (source as ReadableStream).getReader === "function") body = source as ReadableStream<Uint8Array>;
    else { body = String(source); if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8"); }
    this.#source = body;
  }
  get bodyUsed() { return this.#used; }
  get body(): ReadableStream<Uint8Array> | null {
    if (this.#source === null) return null;
    if (this.#stream) return this.#stream;
    const source = this.#source;
    if (typeof (source as ReadableStream).getReader === "function") return this.#stream = source as ReadableStream<Uint8Array>;
    this.#stream = new ReadableStream<Uint8Array>({ async start(controller) {
      const bytes = typeof source === "string" ? encoder.encode(source) : source instanceof URLSearchParams ? encoder.encode(source.toString()) : await bytesOf(source);
      if (bytes.length) controller.enqueue(bytes);
      controller.close();
    } });
    return this.#stream;
  }
  protected sourceForClone() { if (this.#used) throw new TypeError("Body already used"); const stream = this.body; if (!stream) return null; const [one, two] = stream.tee(); this.#stream = one; this.#source = one; return two; }
  async bytes() {
    if (this.#used) throw new TypeError("Body already used");
    this.#used = true;
    const source = this.#source;
    if (source === null) return new Uint8Array(0);
    if (typeof source === "string") return encoder.encode(source);
    if (source instanceof URLSearchParams) return encoder.encode(source.toString());
    if (source instanceof Uint8Array && !this.#stream) return source;
    if (source instanceof Blob && !this.#stream) return new Uint8Array(await source.arrayBuffer());
    return await drain(this.body!);
  }
  async arrayBuffer() { const bytes = await this.bytes(); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer; }
  async text() { return new TextDecoder().decode(await this.bytes()); }
  async json() { return JSON.parse(await this.text()); }
  async blob() { return new Blob([await this.bytes()], { type: this.headers.get("content-type") ?? "" }); }
  async formData() {
    const type = this.headers.get("content-type") ?? "";
    if (/multipart\/form-data/i.test(type)) return parseMultipart(await this.bytes(), type);
    const form = new FormData();
    for (const [key, value] of new URLSearchParams(await this.text())) form.append(key, value);
    return form;
  }
}

export class Request extends Body {
  readonly url: string; readonly method: string; readonly headers: Headers; readonly signal: AbortSignal; readonly redirect: string; readonly credentials: string; readonly mode: string; readonly cache: string;
  constructor(input: string | URL | Request, init: Record<string, unknown> = {}) {
    const from = input instanceof Request ? input : undefined;
    const headers = new Headers((init.headers as never) ?? from?.headers);
    super(init.body !== undefined ? init.body : from ? from.sourceForClone() : null, headers);
    this.headers = headers;
    this.url = from ? from.url : new URL(String(input)).href;
    this.method = String(init.method ?? from?.method ?? "GET").toUpperCase();
    this.signal = (init.signal as AbortSignal | undefined) ?? from?.signal ?? new AbortController().signal;
    this.redirect = String(init.redirect ?? from?.redirect ?? "follow"); this.credentials = String(init.credentials ?? "same-origin"); this.mode = String(init.mode ?? "cors"); this.cache = String(init.cache ?? "default");
  }
  clone() { return new Request(this); }
}

export class Response extends Body {
  readonly status: number; readonly statusText: string; readonly headers: Headers; readonly type: string = "default"; url = ""; redirected = false;
  constructor(body: unknown = null, init: { status?: number; statusText?: string; headers?: unknown } = {}) {
    const headers = new Headers(init.headers as never);
    super(body, headers);
    this.headers = headers; this.status = init.status ?? 200; this.statusText = init.statusText ?? "";
  }
  get ok() { return this.status >= 200 && this.status < 300; }
  clone() { const response = new Response(this.sourceForClone(), { status: this.status, statusText: this.statusText, headers: this.headers }); response.url = this.url; return response; }
  static json(data: unknown, init: { status?: number; statusText?: string; headers?: unknown } = {}) {
    const headers = new Headers(init.headers as never);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(JSON.stringify(data), { ...init, headers });
  }
  static error() { return new Response(null, { status: 0 }); }
  static redirect(url: string, status = 302) { return new Response(null, { status, headers: { location: String(url) } }); }
}

type Pending = { resolve(response: Response): void; reject(error: unknown): void; controller?: ReadableStreamDefaultController<Uint8Array> };
const pending = new Map<number, Pending>();
let nextFetch = 1;
(globalThis as unknown as Record<string, unknown>).__oxFetchEvent = (id: number, kind: string, payload: string) => {
  const entry = pending.get(id);
  if (!entry) return;
  if (kind === "response") {
    const head = JSON.parse(payload) as { status: number; statusText: string; headers: [string, string][]; url: string };
    const stream = new ReadableStream<Uint8Array>({ start(controller) { entry.controller = controller; }, cancel() { pending.delete(id); native.fetchAbort(id); } });
    const response = new Response(head.status === 204 || head.status === 304 ? null : stream, { status: head.status, statusText: head.statusText, headers: head.headers });
    response.url = head.url;
    entry.resolve(response);
  } else if (kind === "data") entry.controller?.enqueue(b64.decode(payload));
  else if (kind === "end") { pending.delete(id); try { entry.controller?.close(); } catch {} }
  else if (kind === "error") { pending.delete(id); const error = new TypeError(`fetch failed: ${payload}`); if (entry.controller) { try { entry.controller.error(error); } catch {} } else entry.reject(error); }
};
export async function fetch(input: string | URL | Request, init?: Record<string, unknown>) {
  const request = new Request(input, init);
  if (request.signal.aborted) throw (request.signal as AbortSignal & { reason?: unknown }).reason ?? new DOMException("Aborted", "AbortError");
  const body = request.method === "GET" || request.method === "HEAD" ? new Uint8Array(0) : await request.bytes();
  const id = nextFetch++;
  return await new Promise<Response>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    request.signal.addEventListener("abort", () => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id); native.fetchAbort(id);
      const reason = (request.signal as AbortSignal & { reason?: unknown }).reason ?? new DOMException("Aborted", "AbortError");
      if (entry.controller) { try { entry.controller.error(reason); } catch {} } else reject(reason);
    }, { once: true });
    native.fetch(id, JSON.stringify({ method: request.method, url: request.url, headers: [...request.headers], redirect: request.redirect }), b64.encode(body));
  });
}

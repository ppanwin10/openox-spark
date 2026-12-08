// The Swift side installs `__ox` before the bundle runs. Every call is synchronous on the JavaScript queue unless it takes a callback id.
import { decodeBase64, encodeBase64 } from "./base64";

export interface Native {
  log(level: string, text: string): void;
  now(): number;
  timer(id: number, ms: number): void;
  clearTimer(id: number): void;
  random(count: number): string;
  hash(algorithm: string, base64: string): string;
  hmac(algorithm: string, key: string, base64: string): string;
  fs(op: string, json: string): string;
  sqlOpen(path: string, readonly: boolean): number;
  sql(handle: number, op: string, sql: string, params: string): string;
  sqlClose(handle: number): void;
  fetch(id: number, json: string, body: string): void;
  fetchAbort(id: number): void;
  respond(id: number, kind: string, payload: string): void;
  /** Resolves a host name off the JavaScript thread; the answer comes to `__oxLookupDone(id, json, error)`. */
  lookup(id: number, host: string, family: number): void;
  ecGenerate(): string;
}
export const native = (globalThis as unknown as { __ox: Native }).__ox;
export const b64 = { encode: encodeBase64, decode: decodeBase64 };

import { atob, btoa } from "../base64";
import { native } from "../native";
const scope = globalThis as unknown as Record<string, unknown>;
scope.atob = atob; scope.btoa = btoa; scope.global = globalThis;
const text = (values: unknown[]) => values.map(value => typeof value === "string" ? value : value instanceof Error ? `${value.name}: ${value.message}\n${value.stack ?? ""}` : (() => { try { return JSON.stringify(value); } catch { return String(value); } })()).join(" ");
scope.console = { log: (...values: unknown[]) => native.log("info", text(values)), info: (...values: unknown[]) => native.log("info", text(values)), debug: () => {},
  warn: (...values: unknown[]) => native.log("warning", text(values)), error: (...values: unknown[]) => native.log("error", text(values)), trace: () => {}, time() {}, timeEnd() {}, assert: (condition: unknown, ...values: unknown[]) => { if (!condition) native.log("warning", `assertion failed: ${text(values)}`); }, group() {}, groupEnd() {}, table() {}, dir() {} };
class DOMException extends Error { override name: string; constructor(message = "", name = "Error") { super(message); this.name = name; } get code() { return 0; } }
if (typeof scope.DOMException !== "function") scope.DOMException = DOMException;
scope.performance = { now: () => native.now(), timeOrigin: Date.now() - native.now(), mark() {}, measure() {} };

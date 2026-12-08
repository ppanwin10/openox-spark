import { native } from "./native";
// JavaScriptCore has no timers; the native side calls back __oxTimerFired(id) on the JavaScript queue.
type Timer = { callback: (...args: unknown[]) => void; args: unknown[]; every?: number };
const timers = new Map<number, Timer>();
let next = 1;
const scope = globalThis as unknown as Record<string, unknown>;
scope.__oxTimerFired = (id: number) => {
  const timer = timers.get(id);
  if (!timer) return;
  if (timer.every !== undefined) native.timer(id, timer.every); else timers.delete(id);
  timer.callback(...timer.args);
};
const handle = (id: number) => ({ id, unref() { return this; }, ref() { return this; }, hasRef: () => true, [Symbol.toPrimitive]: () => id });
const add = (callback: (...args: unknown[]) => void, ms: unknown, args: unknown[], every: boolean) => {
  const id = next++, delay = Math.max(0, Number(ms) || 0);
  timers.set(id, { callback, args, ...(every ? { every: Math.max(1, delay) } : {}) });
  native.timer(id, delay);
  return handle(id);
};
const clear = (value: unknown) => {
  const id = typeof value === "number" ? value : (value as { id?: number } | undefined)?.id;
  if (id === undefined || !timers.delete(id)) return;
  native.clearTimer(id);
};
scope.setTimeout = (callback: (...args: unknown[]) => void, ms?: unknown, ...args: unknown[]) => add(callback, ms, args, false);
scope.setInterval = (callback: (...args: unknown[]) => void, ms?: unknown, ...args: unknown[]) => add(callback, ms, args, true);
scope.setImmediate = (callback: (...args: unknown[]) => void, ...args: unknown[]) => add(callback, 0, args, false);
scope.clearTimeout = clear; scope.clearInterval = clear; scope.clearImmediate = clear;
if (typeof scope.queueMicrotask !== "function") scope.queueMicrotask = (callback: () => void) => { void Promise.resolve().then(callback); };

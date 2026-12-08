const env = (globalThis as unknown as { __oxEnv?: Record<string, string> }).__oxEnv ?? {};
const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
const started = Date.now();
export const process = {
  env, platform: "ios", arch: "arm64", pid: 1, ppid: 0, argv: ["openox-phone"], execArgv: [], execPath: "", version: "v22.0.0", versions: { node: "22.0.0" } as Record<string, string>,
  cwd: () => env.OX_PHONE_DATA ?? "/", chdir() {}, umask: () => 0o022, exitCode: 0,
  exit(code?: number) { throw new Error(`process.exit(${code ?? 0}) in the phone core`); },
  nextTick(callback: (...args: unknown[]) => void, ...args: unknown[]) { queueMicrotask(() => callback(...args)); },
  hrtime: Object.assign((previous?: [number, number]) => { const now = performance.now(), seconds = Math.floor(now / 1000), nanos = Math.floor((now % 1000) * 1e6); if (!previous) return [seconds, nanos]; let s = seconds - previous[0], n = nanos - previous[1]; if (n < 0) { s -= 1; n += 1e9; } return [s, n]; },
    { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
  uptime: () => (Date.now() - started) / 1000,
  memoryUsage: Object.assign(() => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }), { rss: () => 0 }),
  on(event: string, listener: (...args: unknown[]) => void) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event)!.add(listener); return process; },
  once(event: string, listener: (...args: unknown[]) => void) { return process.on(event, listener); },
  off(event: string, listener: (...args: unknown[]) => void) { listeners.get(event)?.delete(listener); return process; },
  removeListener(event: string, listener: (...args: unknown[]) => void) { return process.off(event, listener); },
  emit(event: string, ...args: unknown[]) { for (const listener of listeners.get(event) ?? []) listener(...args); return true; },
  emitWarning(warning: unknown) { console.warn(String(warning)); },
  stdout: { write(text: string) { console.log(String(text).replace(/\n$/, "")); return true; }, isTTY: false },
  stderr: { write(text: string) { console.error(String(text).replace(/\n$/, "")); return true; }, isTTY: false },
  stdin: { isTTY: false }, features: {}, release: { name: "node" }, title: "openox-phone",
};
export default process;

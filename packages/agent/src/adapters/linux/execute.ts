import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { OxError } from "./functions";

export interface ExecutionClock { pause(): void; resume(): void }
export interface ScriptLimits { activeMs: number; maxLines: number; maxBytes: number;
  /** Decision 0311: a result too long to come with a line for each of its fields comes without those lines, instead of without its start. */ whole?: boolean }
export type ScriptCall = (name: string, args: unknown, signal: AbortSignal, clock: ExecutionClock) => Promise<unknown>;

const prelude = (contracts: Record<string, unknown>) => `const ox=(()=>{const C=${JSON.stringify(contracts)};const root={};`
  + `const fail=r=>{const f=(r&&r.error)||{};const e=new Error(String(f.message||"Operation failed"));e.name="OxError";e.code=String(f.code||"operation_failed");e.recovery=String(f.recovery||"");`
  + `e.message=e.code+": "+e.message+(e.recovery?" Recovery: "+e.recovery:"");throw e;};`
  + `const call=(n,a)=>__oxCall(n,a===undefined?{}:a).then(r=>r&&r.ok?r.value:fail(r));`
  + `for(const n of Object.keys(C)){const p=n.split(".").slice(1);let t=root;for(const k of p.slice(0,-1))t=t[k]||(t[k]={});`
  + `const f=a=>call(n,a);f.help=()=>C[n]?JSON.stringify(C[n]):n+" is not available on this Host.";t[p[p.length-1]]=f;}`
  + `const ns=(t,pre)=>{for(const[k,v]of Object.entries(t))if(v&&typeof v==="object")ns(v,pre+"."+k);`
  + `Object.defineProperty(t,"help",{value:()=>Object.keys(C).filter(n=>n.startsWith(pre+".")&&C[n]).join("\\n")});};ns(root,"ox");return root;})();`;

function written(value: unknown, limits: ScriptLimits) {
  const text = JSON.stringify(value, null, 2);
  return limits.whole && (text.split("\n").length > limits.maxLines || new TextEncoder().encode(text).length > limits.maxBytes) ? JSON.stringify(value) : text;
}

function clip(text: string, limits: ScriptLimits) {
  const encoder = new TextEncoder();
  let lines = text.split("\n");
  let clipped = false;
  if (lines.length > limits.maxLines) { lines = lines.slice(-limits.maxLines); clipped = true; }
  while (lines.length > 1 && encoder.encode(lines.join("\n")).length > limits.maxBytes) { lines.shift(); clipped = true; }
  let kept = lines.join("\n");
  const bytes = encoder.encode(kept);
  if (bytes.length > limits.maxBytes) {
    let start = bytes.length - limits.maxBytes;
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
    kept = new TextDecoder().decode(bytes.subarray(start));
    return `[Earlier output omitted; showing the last ${bytes.length - start} bytes.]\n${kept}`;
  }
  return clipped ? `[Earlier output omitted; showing the last ${lines.length} lines.]\n${kept}` : kept;
}

const bridge = (call: ScriptCall, clock: ExecutionClock) => ({
  name: "__oxCall", spread: true,
  execute: async (args: unknown[], context: { signal: AbortSignal }) => {
    const [name, input] = args as [unknown, unknown];
    try { return { ok: true, value: await call(String(name), input, context.signal, clock) ?? null }; }
    catch (error) {
      const failure = error instanceof OxError ? error
        : new OxError((error as { code?: string }).code ?? "operation_failed", error instanceof Error ? error.message : String(error));
      return { ok: false, error: { code: failure.code, message: failure.message, recovery: failure.recovery } };
    }
  },
});

type RealmResult = { ok: true; value: unknown; output: { type: "text"; text: string }[] }
  | { ok: false; error: { kind: "script" | "aborted"; name?: string; message: string; stack?: string }; output: { type: "text"; text: string }[] };
/**
 * Decision 0082: This iPhone's core has no worker threads or WebAssembly sandbox, so there the Host's own scripts (a direct tool's generated source; the
 * model's code is never run there, since the phone offers no `execute` tool) run in the core's realm, with the same `ox` bridge, output and limits.
 */
async function ownRealm(code: string, global: ReturnType<typeof bridge>, signal: AbortSignal): Promise<RealmResult> {
  const output: { type: "text"; text: string }[] = [];
  const print = (...values: unknown[]) => { output.push({ type: "text", text: values.map(value => typeof value === "string" ? value : JSON.stringify(value)).join(" ") }); };
  const console = { log: print, info: print, warn: print, error: print, debug: print };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
  let stop: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => { stop = () => reject(new Error("aborted")); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); });
  try {
    const run = new AsyncFunction(global.name, "console", code);
    const value = await Promise.race([run((...args: unknown[]) => global.execute(args, { signal }), console), aborted]);
    return { ok: true, value, output };
  } catch (error) {
    if (signal.aborted) return { ok: false, error: { kind: "aborted", message: "aborted" }, output };
    // The error itself, not its stack: JavaScriptCore's stack has only frames (no "Name: message"), and they're the core's minified code.
    const failure = error instanceof Error ? error : new Error(String(error));
    return { ok: false, error: { kind: "script", name: failure.name, message: failure.message }, output };
  } finally { if (stop) signal.removeEventListener("abort", stop); }
}

export async function evaluateScript(source: string, input: unknown, contracts: Record<string, unknown>, call: ScriptCall, clock: ExecutionClock, signal: AbortSignal) {
  const sandbox = new CodemodeSandbox({ timeoutMs: Infinity, memoryLimitBytes: 128 * 1024 * 1024, globals: [bridge(call, clock)] });
  try {
    const result = await sandbox.execute(`${prelude(contracts)}const args=${JSON.stringify(input ?? {})};\n${source}`, { signal });
    const logs = result.output.flatMap(item => item.type === "text" ? [item.text] : []);
    if (!result.ok) {
      const message = result.error.kind === "aborted" ? "Script was cancelled" : `${result.error.name ?? "Error"}: ${result.error.message}`;
      throw new OxError("script_failed", message, "Read the script and its inputs, fix the cause, then retry once.");
    }
    return { value: result.value ?? null, logs };
  } finally { await sandbox.close(); }
}

export async function runScript(source: string, contracts: Record<string, unknown>, call: ScriptCall, signal: AbortSignal | undefined, limits: ScriptLimits, inRealm = false) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) controller.abort();
  const started = Date.now();
  let waited = 0;
  let since: number | undefined;
  let paused = 0;
  let timedOut = false;
  const clock: ExecutionClock = {
    pause() { if (paused++ === 0) since = Date.now(); },
    resume() {
      if (paused === 0) return;
      if (--paused === 0 && since !== undefined) { waited += Date.now() - since; since = undefined; }
    },
  };
  const watchdog = setInterval(() => {
    const now = Date.now();
    if (now - started - waited - (since === undefined ? 0 : now - since) > limits.activeMs) { timedOut = true; controller.abort(); }
  }, 250);
  const sandbox = inRealm ? undefined : new CodemodeSandbox({ timeoutMs: Infinity, memoryLimitBytes: 256 * 1024 * 1024, globals: [bridge(call, clock)] });
  try {
    const result = sandbox ? await sandbox.execute(prelude(contracts) + source, { signal: controller.signal })
      : await ownRealm(prelude(contracts) + source, bridge(call, clock), controller.signal);
    const lines = result.output.flatMap(item => item.type === "text" ? [item.text] : []);
    if (result.ok && result.value !== undefined) lines.push(typeof result.value === "string" ? result.value : written(result.value, limits));
    if (!result.ok) {
      lines.push(timedOut ? `Execution exceeded the ${Math.round(limits.activeMs / 1000)}-second active time limit and was stopped.`
        : result.error.kind === "aborted" ? "Execution was cancelled."
        : result.error.stack ?? `${result.error.name ?? "Error"}: ${result.error.message}`);
    }
    const text = clip(lines.join("\n"), limits);
    const empty = result.ok
      ? "(Execution completed with no model-visible output. Return a value or print it with console.log to inspect results. Calls may already have taken effect; inspect state instead of repeating writes.)"
      : "(Execution failed without diagnostic output. Inspect the execution and current state before retrying.)";
    return { text: text || empty, isError: !result.ok };
  } finally {
    clearInterval(watchdog);
    signal?.removeEventListener("abort", stop);
    await sandbox?.close();
  }
}

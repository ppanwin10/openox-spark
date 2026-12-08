import { AbortController, AbortSignal } from "abort-controller/dist/abort-controller.mjs";
import { EventTarget } from "event-target-shim";
type Abortable = { abort(reason?: unknown): void; signal: AbortSignal };
class Event {
  readonly type: string; readonly bubbles: boolean; readonly cancelable: boolean; readonly composed: boolean; readonly timeStamp = performance.now();
  defaultPrevented = false; target: unknown = null; currentTarget: unknown = null; eventPhase = 0; isTrusted = false;
  static readonly NONE = 0; static readonly CAPTURING_PHASE = 1; static readonly AT_TARGET = 2; static readonly BUBBLING_PHASE = 3;
  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; composed?: boolean } = {}) { this.type = String(type); this.bubbles = !!init.bubbles; this.cancelable = !!init.cancelable; this.composed = !!init.composed; }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() {} stopImmediatePropagation() {} composedPath() { return []; }
}
class CustomEvent<T = unknown> extends Event { readonly detail: T; constructor(type: string, init: { detail?: T } & Record<string, unknown> = {}) { super(type, init as EventInit); this.detail = init.detail as T; } }
class MessageEvent<T = unknown> extends Event {
  readonly data: T; readonly origin: string; readonly lastEventId: string; readonly source: unknown; readonly ports: unknown[];
  constructor(type: string, init: { data?: T; origin?: string; lastEventId?: string; source?: unknown; ports?: unknown[] } & Record<string, unknown> = {}) { super(type, init as EventInit); this.data = init.data as T; this.origin = init.origin ?? ""; this.lastEventId = init.lastEventId ?? ""; this.source = init.source ?? null; this.ports = init.ports ?? []; }
}
Object.assign(globalThis, { EventTarget, Event, CustomEvent, MessageEvent, AbortController, AbortSignal });
const original = AbortController.prototype.abort;
(AbortController.prototype as unknown as Abortable).abort = function (this: Abortable, reason?: unknown) {
  if (!this.signal.aborted) Object.defineProperty(this.signal, "reason", { value: reason ?? new DOMException("This operation was aborted", "AbortError"), configurable: true });
  original.call(this as never);
};
const statics = AbortSignal as unknown as Record<string, unknown>;
statics.abort = (reason?: unknown) => { const controller = new AbortController() as unknown as Abortable; controller.abort(reason); return controller.signal; };
statics.timeout = (ms: number) => { const controller = new AbortController() as unknown as Abortable; setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms); return controller.signal; };
statics.any = (signals: AbortSignal[]) => {
  const controller = new AbortController() as unknown as Abortable;
  for (const signal of signals) {
    if (signal.aborted) { controller.abort((signal as unknown as { reason?: unknown }).reason); break; }
    signal.addEventListener("abort", () => controller.abort((signal as unknown as { reason?: unknown }).reason), { once: true });
  }
  return controller.signal;
};
(AbortSignal.prototype as unknown as Record<string, unknown>).throwIfAborted = function (this: AbortSignal & { reason?: unknown }) { if (this.aborted) throw this.reason ?? new DOMException("This operation was aborted", "AbortError"); };

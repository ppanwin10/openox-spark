// Types for the packages the core's shims use that ship none.
declare module "text-encoding" {
  export const TextDecoder: new (label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean }) => { decode(input?: ArrayBufferView | ArrayBuffer, options?: { stream?: boolean }): string };
  export const TextEncoder: new () => { encode(input?: string): Uint8Array };
}
declare module "whatwg-url" {
  export const URL: typeof globalThis.URL;
  export const URLSearchParams: typeof globalThis.URLSearchParams;
}
declare module "abort-controller/dist/abort-controller.mjs" {
  export const AbortController: typeof globalThis.AbortController;
  export const AbortSignal: typeof globalThis.AbortSignal;
}
declare module "@ungap/structured-clone" {
  const structuredClone: <T>(value: T, options?: unknown) => T;
  export default structuredClone;
}

export const promisify = (fn: (...args: unknown[]) => void) => (...args: unknown[]) => new Promise((resolve, reject) => fn(...args, (error: unknown, value: unknown) => error ? reject(error) : resolve(value)));
export const inspect = (value: unknown) => { try { return JSON.stringify(value); } catch { return String(value); } };
export const format = (...values: unknown[]) => values.map(value => typeof value === "string" ? value : inspect(value)).join(" ");
export const types = { isUint8Array: (value: unknown) => value instanceof Uint8Array, isDate: (value: unknown) => value instanceof Date, isRegExp: (value: unknown) => value instanceof RegExp, isPromise: (value: unknown) => value instanceof Promise };
export const isDeepStrictEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const TextEncoder = globalThis.TextEncoder, TextDecoder = globalThis.TextDecoder;
export default { promisify, inspect, format, types, isDeepStrictEqual, TextEncoder, TextDecoder };

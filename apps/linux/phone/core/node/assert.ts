export default function assert(value: unknown, message?: string) { if (!value) throw new Error(message ?? "Assertion failed"); }
export const ok = assert, strict = assert;
export const equal = (a: unknown, b: unknown, message?: string) => assert(a == b, message);
export const strictEqual = (a: unknown, b: unknown, message?: string) => assert(a === b, message);
export const deepStrictEqual = (a: unknown, b: unknown, message?: string) => assert(JSON.stringify(a) === JSON.stringify(b), message);
export const notStrictEqual = (a: unknown, b: unknown, message?: string) => assert(a !== b, message);

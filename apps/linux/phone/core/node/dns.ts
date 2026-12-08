// Decision 0082: DNS for the phone core, through the system's resolver (getaddrinfo in the app), so the Host's check that a web address is public works
// as on a computer. Only lookup: the core resolves names for that check and nothing else.
import { native } from "../native";

type Entry = { address: string; family: 4 | 6 };
type Options = { all?: boolean; family?: number; verbatim?: boolean };
const waiting = new Map<number, { resolve(entries: Entry[]): void; reject(error: Error): void }>();
let next = 1;
(globalThis as unknown as { __oxLookupDone(id: number, json: string, error: string): void }).__oxLookupDone = (id, json, error) => {
  const entry = waiting.get(id);
  if (!entry) return;
  waiting.delete(id);
  if (error) entry.reject(Object.assign(new Error(`getaddrinfo ${error}`), { code: error }));
  else entry.resolve(JSON.parse(json) as Entry[]);
};

export async function lookup(hostname: string, options: number | Options = {}) {
  const settings: Options = typeof options === "number" ? { family: options } : options ?? {};
  const family = settings.family === 4 || settings.family === 6 ? settings.family : 0;
  const entries = await new Promise<Entry[]>((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    native.lookup(id, String(hostname), family);
  });
  if (!entries.length) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
  return settings.all ? entries : entries[0]!;
}
// The rest of DNS isn't the core's: importing works (a module the phone leaves out may name them), using them throws.
import { Resolver, resolve, resolve4, resolve6, resolveTxt, reverse } from "./unavailable";
export { Resolver, resolve, resolve4, resolve6, resolveTxt, reverse };
export const promises = { lookup, Resolver, resolve, resolve4, resolve6, resolveTxt, reverse };
export default { lookup, promises, Resolver, resolve, resolve4, resolve6, resolveTxt, reverse };

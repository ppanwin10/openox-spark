import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { sizeText } from "../../../../apps/linux/src/health";
import { Made, sharedMade } from "../../../../apps/linux/src/made";

export const made = new Made(process.env.OPENOX_MADE_DIR || sharedMade);

export async function useSimulator(udid: string, name: string) {
  if (!(await made.list()).some(item => item.simulator === udid)) await made.note({ simulator: udid, what: name });
  return (await made.used(udid))!;
}

if (import.meta.main) {
  const [action, target, ...words] = Bun.argv.slice(2), what = words.join(" ");
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  if (action === "add" && target && what) {
    const path = await realpath(resolve(target));
    await made.note({ path, what });
    console.log(`${path} is cleared once it has been unused for three days`);
  } else if (action === "list" && !target) {
    for (const item of await made.kept()) console.log(`${sizeText(item.bytes).padStart(8)}  ${day(item.usedAt)}  ${item.what}  ${item.path ?? item.simulator}`);
  } else if (action === "clear" && (!target || target === "--all")) {
    const cleared = await made.clear({ all: target === "--all" });
    for (const item of cleared) console.log(`${sizeText(item.bytes).padStart(8)}  ${item.why}  ${item.what}`);
    console.log(`${sizeText(cleared.reduce((sum, item) => sum + item.bytes, 0))} cleared`);
  } else throw new Error("Usage: made.ts add <path> <what it is> | list | clear [--all]");
}

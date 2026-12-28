import { readFile, statfs } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";

/** Decision 0299: how this computer is doing. `load`: work waiting for each core. */
export interface Machine { free: number; total: number; battery?: { percent: number; plugged: boolean }; load: number; memory: "ok" | "critical"; heat: "ok" | "hot" }
/** What is bad enough for heavy work to wait. */
export const strains = ["space", "battery", "heat", "memory", "busy"] as const;
export type Strain = typeof strains[number];
export const lowSpace = 0.1, lowBattery = 20;

export function strainsOf({ free, total, battery, load, memory, heat }: Machine): Strain[] {
  return [...free < total * lowSpace ? ["space" as const] : [], ...battery && !battery.plugged && battery.percent < lowBattery ? ["battery" as const] : [], ...heat === "hot" ? ["heat" as const] : [],
    ...memory === "critical" ? ["memory" as const] : [], ...load > 2 ? ["busy" as const] : []];
}
/** What macOS says about its battery, memory and heat. What can't be read counts as fine. */
export function parseMachine({ battery = "", memory = "", heat = "" }: { battery?: string; memory?: string; heat?: string }): Pick<Machine, "battery" | "memory" | "heat"> {
  const percent = /\bInternalBattery\b.*?(\d{1,3})%/.exec(battery)?.[1];
  return { ...percent ? { battery: { percent: Number(percent), plugged: /drawing from 'AC Power'/.test(battery) } } : {}, memory: memory.trim() === "4" ? "critical" : "ok", heat: Number(/(\d+)\s*$/.exec(heat)?.[1] ?? 0) >= 2 ? "hot" : "ok" };
}
const said = async (...command: string[]) => {
  try { return await new Response(Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000 }).stdout).text(); } catch { return ""; }
};
export async function readMachine(place = "/"): Promise<Machine> {
  // A test's own computer: a file that says how it is doing.
  if (process.env.OX_TEST_MACHINE) return JSON.parse(await readFile(process.env.OX_TEST_MACHINE, "utf8")) as Machine;
  const mac = process.platform === "darwin", [disk, battery, memory, heat] = await Promise.all([statfs(place), ...mac ? [said("/usr/bin/pmset", "-g", "batt"), said("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"), said("/usr/bin/notifyutil", "-g", "com.apple.system.thermalpressurelevel")] : []]);
  return { free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize, load: loadavg()[0]! / availableParallelism(), ...parseMachine({ battery, memory, heat }) };
}
/** Read when work is about to start or is under way, never on a clock of its own. */
export const machine = { read: readMachine };

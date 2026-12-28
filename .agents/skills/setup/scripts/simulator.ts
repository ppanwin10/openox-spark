import { rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../../../lib.ts";
import { useSimulator } from "./made.ts";

export { claimSimulator } from "../../../../apps/linux/src/simulator-claim";

export async function resolveSimulator(device: string) {
  const { stdout } = await run(["xcrun", "simctl", "list", "devices", "available", "--json"], { capture: true });
  const inventory = JSON.parse(stdout) as {
    devices?: Record<string, Array<{ name: string; udid: string; state: string; isAvailable?: boolean }>>;
  };
  const targets = Object.entries(inventory.devices ?? {}).flatMap(([runtime, devices]) =>
    devices.map(candidate => ({ ...candidate, runtime })))
    .filter(candidate => (candidate.name === device || candidate.udid === device) && candidate.isAvailable !== false);
  if (targets.length !== 1) throw new Error(`Simulator ${device} is unavailable or ambiguous; provision the QA pool first`);
  return targets[0]!;
}

export async function requireSimulator(device: string): Promise<boolean> {
  const target = await resolveSimulator(device);
  const version = Number(device.slice(-1)) <= 3 ? 26 : 27;
  if (!target.runtime.includes(`.iOS-${version}-`)) throw new Error(`${device} must run iOS ${version}`);
  if (target.state !== "Booted" && target.state !== "Shutdown") throw new Error(`${device} is ${target.state}; wait before running QA`);
  return target.state === "Booted";
}

const posters = "data/Library/Application Support/PRBPosterExtensionDataStore";
const bootSnapshots = new Bun.Glob("*/Extensions/*/*/*/versions/*/scratch/SnapshotCache.cachedb");
const homeSnapshots = new Bun.Glob("*/Extensions/*/*/*/versions/*/RuntimeSnapshot-*.atx");
const find = async (glob: Bun.Glob, cwd: string) => {
  try { return await Array.fromAsync(glob.scan({ cwd, onlyFiles: false, absolute: true })); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
};

export async function tidySimulator(device: string) {
  const target = await resolveSimulator(device);
  if (!/^ox-[1-5]$/.test(target.name)) throw new Error(`${target.name} isn't one of the test simulators`);
  if (target.state !== "Shutdown") throw new Error(`${target.name} is ${target.state}; shut it down first`);
  const store = join(homedir(), "Library/Developer/CoreSimulator/Devices", target.udid, posters);
  const drawn = await Promise.all((await find(homeSnapshots, store)).map(async path => ({ path, folder: dirname(path), at: (await stat(path)).mtimeMs })));
  const newest = new Map<string, number>();
  for (const { folder, at } of drawn) newest.set(folder, Math.max(at, newest.get(folder) ?? 0));
  const stale = [...await find(bootSnapshots, store), ...drawn.filter(({ folder, at }) => at < newest.get(folder)!).map(({ path }) => path)];
  for (const path of stale) await rm(path, { recursive: true, force: true });
  const { bytes } = await useSimulator(target.udid, target.name);
  return { name: target.name, removed: stale.length, bytes: bytes! };
}

if (import.meta.main) {
  const [action, device] = Bun.argv.slice(2);
  if (action !== "tidy" || !device) throw new Error("Usage: simulator.ts tidy <ox-1 … ox-5>");
  const { name, removed, bytes } = await tidySimulator(device);
  console.log(`${name}: ${removed} old wallpaper snapshots removed, ${Math.round(bytes / 1e6)} MB left`);
}

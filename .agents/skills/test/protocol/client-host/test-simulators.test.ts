import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, utimes } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, run } from "../../../../lib.ts";
import { iosTarget } from "../../../setup/scripts/ios";
import { claimSimulator, resolveSimulator } from "../../../setup/scripts/simulator";

const script = join(ROOT, ".agents/skills/setup/scripts/simulator.ts");
const posters = "data/Library/Application Support/PRBPosterExtensionDataStore/61/Extensions/com.apple.MercuryPoster";
const udid = "00000000-0000-4000-8000-000000000004", other = "00000000-0000-4000-8000-000000000009";
const files = async (folder: string) => (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name).toSorted();

async function fakeSimulators(state: string, work: (devices: string, tidy: (name: string) => Promise<{ code: number; output: string }>) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "test-simulators-")), devices = join(home, "Library/Developer/CoreSimulator/Devices"), tools = join(home, "bin");
  try {
    for (const id of [udid, other]) {
      const poster = join(devices, id, posters, "configurations/7E95/versions/0");
      await Bun.write(join(poster, "configuration.plist"), "the wallpaper itself");
      await Bun.write(join(devices, id, "data/Documents/kept.txt"), "kept");
      for (const [index, boot] of ["first", "second", "third"].entries()) {
        await Bun.write(join(poster, `RuntimeSnapshot-${boot}-home.atx`), boot);
        await utimes(join(poster, `RuntimeSnapshot-${boot}-home.atx`), index + 1, index + 1);
        for (const layer of ["Composite", "Floating"]) await Bun.write(join(poster, `scratch/SnapshotCache.cachedb/PosterSnapshotCache.bundle/SnapshotBundles/${boot}/Snapshot.pks/Resources/${layer}.atx`), boot);
      }
    }
    await mkdir(tools, { recursive: true });
    const inventory = { devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-3": [{ name: "ox-4", udid, state, isAvailable: true }, { name: "iPhone 17 Pro", udid: other, state: "Shutdown", isAvailable: true }] } };
    await Bun.write(join(tools, "xcrun"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(inventory)}\nJSON\n`);
    await chmod(join(tools, "xcrun"), 0o755);
    await work(devices, async name => {
      const child = Bun.spawn([process.execPath, script, "tidy", name], { env: { ...process.env, HOME: home, PATH: `${tools}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
      return { code: await child.exited, output: await new Response(child.stdout).text() + await new Response(child.stderr).text() };
    });
  } finally { await rm(home, { recursive: true, force: true }); }
}

test("TSM-01 a test simulator that was started three times keeps one set of what iOS draws of its wallpapers, and everything else", async () => {
  await fakeSimulators("Shutdown", async (devices, tidy) => {
    const done = await tidy("ox-4");
    expect([done.code, done.output]).toEqual([0, expect.stringContaining("ox-4")]);
    expect(await files(join(devices, udid))).toEqual(["RuntimeSnapshot-third-home.atx", "configuration.plist", "kept.txt"]);
    expect((await tidy("ox-4")).code).toBe(0);
    expect(await files(join(devices, udid))).toHaveLength(3);
    // From now on OpenOx knows it: how much it takes after each use, and that it is a test simulator of its own.
    const record = join(devices, "../../../Application Support/OpenOx/made"), [name, ...more] = await readdir(record);
    expect(more).toEqual([]);
    expect(await Bun.file(join(record, name!)).json()).toMatchObject({ simulator: udid, what: "ox-4", sizes: [expect.any(Number), expect.any(Number)] });
  });
});

test("TSM-02 a simulator that is running, or that isn't one of the test simulators, is left as it is", async () => {
  await fakeSimulators("Booted", async (devices, tidy) => {
    expect((await tidy("ox-4")).code).not.toBe(0);
    expect((await tidy("iPhone 17 Pro")).code).not.toBe(0);
    expect((await tidy(other)).code).not.toBe(0);
    for (const id of [udid, other]) expect(await files(join(devices, id))).toHaveLength(11);
  });
});

const device = process.env.OPENOX_TEST_SIMULATOR;
test.if(process.platform === "darwin" && !!device)("TSM-03 a real test simulator doesn't grow with each start", async () => {
  const release = claimSimulator(device!);
  try {
    const target = await resolveSimulator(device!), phone = iosTarget(device!), folder = join(homedir(), "Library/Developer/CoreSimulator/Devices", target.udid, posters, "../..");
    expect(target.state).toBe("Shutdown");
    const size = async () => Number((await run(["du", "-sk", folder], { capture: true })).stdout.split("\t")[0]) / 1024, sizes: number[] = [];
    for (let round = 0; round < 3; round++) {
      await phone.boot();
      await Bun.sleep(25_000);
      await phone.shutdown();
      sizes.push(Math.round(await size()));
    }
    console.log(`${device} wallpapers after each start: ${sizes.join(", ")} MB`);
    expect(sizes[2]! - sizes[1]!).toBeLessThan(20);
    expect(sizes[2]!).toBeLessThan(200);
  } finally { release(); }
}, 400_000);

test("TSM-04 what a task made is put on record by hand and cleared when it is due, and nothing but temporary things can be", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "made-by-hand-"))), made = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, join(ROOT, ".agents/skills/setup/scripts/made.ts"), ...args], { env: { ...process.env, HOME: home }, stdout: "pipe", stderr: "pipe" });
    return { code: await child.exited, output: await new Response(child.stdout).text() };
  };
  try {
    await Bun.write(join(home, "build/Products/App"), "x".repeat(2_000_000));
    await Bun.write(join(home, "Documents/plan.md"), "mine");
    expect((await made("add", join(home, "build"), "An old build")).code).toBe(0);
    for (const place of ["/Users/Shared", homedir(), join(homedir(), "Documents"), tmpdir()]) expect((await made("add", place, "no")).code).not.toBe(0);
    expect((await made("list")).output).toMatch(/^ +2\.?\d* MB {2}\d{4}-\d\d-\d\d {2}An old build {2}.*build\n$/);
    expect((await made("clear")).output).toBe("1 MB cleared\n".replace("1 MB", "0 MB"));
    const [name] = await readdir(join(home, "Library/Application Support/OpenOx/made")), file = join(home, "Library/Application Support/OpenOx/made", name!);
    await Bun.write(file, JSON.stringify({ ...await Bun.file(file).json(), usedAt: Date.now() - 4 * 86_400_000 }));
    expect((await made("clear")).output).toContain("An old build");
    expect([await Bun.file(join(home, "build/Products/App")).exists(), await Bun.file(join(home, "Documents/plan.md")).exists()]).toEqual([false, true]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

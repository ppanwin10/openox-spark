import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ask, lastUser, macApp, notices, parsed, sinceUser, turn, words, type Step } from "./fixtures/agent-turns";
import { callTool, newChat, textOf, useModel, view } from "./fixtures/held-model";
import { fixture, shot } from "./fixtures/model-browser";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { Made } from "../../../../../apps/linux/src/made";
import { answersPress, Health, type HealthHost, type HealthNote } from "../../../../../apps/linux/src/health";
import { machine, parseMachine, readMachine, strainsOf, type Machine } from "../../../../../apps/linux/src/machine";
import { shells } from "../../../../../apps/linux/src/vm/terminal-place";

// Decision 0299: the agent looks at the computer before it works on it, watches what it starts, clears away what OpenOx made, and says something only when something is really wrong (HLT-01–HLT-12).
const day = 24 * 60 * 60_000, gb = 1e9;
const fine: Machine = { free: 200 * gb, total: 500 * gb, battery: { percent: 80, plugged: true }, load: 0.4, memory: "ok", heat: "ok" };
const places: string[] = [];
const place = async () => { const path = await realpath(await mkdtemp(join(tmpdir(), "health-"))); places.push(path); return path; };
afterEach(async () => { for (const path of places.splice(0)) await rm(path, { recursive: true, force: true }); });

test("HLT-01 the readings are taken from what the system says, and only what is really bad counts as a strain", async () => {
  const read = (text: Partial<Record<"battery" | "memory" | "heat", string>>) => { const { battery, memory, heat } = parseMachine(text); return { battery, memory, heat }; };
  expect(read({ battery: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=35979363)\t78%; AC attached; not charging present: true\n", memory: "1\n", heat: "com.apple.system.thermalpressurelevel 0\n" })).toEqual({ battery: { percent: 78, plugged: true }, memory: "ok", heat: "ok" });
  expect(read({ battery: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t9%; discharging; 0:21 remaining present: true\n", memory: "4\n", heat: "com.apple.system.thermalpressurelevel 2\n" })).toEqual({ battery: { percent: 9, plugged: false }, memory: "critical", heat: "hot" });
  // A Mac mini has no battery, and what can't be read is no reason to stop.
  expect(read({ battery: "Now drawing from 'AC Power'\n", memory: "", heat: "" })).toEqual({ battery: undefined, memory: "ok", heat: "ok" });
  expect(read({ memory: "2", heat: "com.apple.system.thermalpressurelevel 1" })).toEqual({ battery: undefined, memory: "ok", heat: "ok" });
  const real = await readMachine();
  expect([real.free > 0, real.free < real.total, real.load >= 0, ["ok", "critical"].includes(real.memory), ["ok", "hot"].includes(real.heat)]).toEqual(Array(5).fill(true));
  const strains = (more: Partial<Machine>) => strainsOf({ ...fine, ...more });
  expect(strains({})).toEqual([]);
  expect([strains({ free: 49 * gb }), strains({ free: 51 * gb })]).toEqual([["space"], []]);
  expect([strains({ battery: { percent: 19, plugged: false } }), strains({ battery: { percent: 19, plugged: true } }), strains({ battery: { percent: 21, plugged: false } }), strains({ battery: undefined })]).toEqual([["battery"], [], [], []]);
  expect([strains({ heat: "hot" }), strains({ memory: "critical" }), strains({ load: 2.1 }), strains({ load: 1.9 })]).toEqual([["heat"], ["memory"], ["busy"], []]);
  expect(strains({ free: 1 * gb, heat: "hot", battery: { percent: 3, plugged: false } })).toEqual(["space", "battery", "heat"]);
});

test("HLT-02 only what OpenOx itself made is cleared, once it has been unused for three days: not a link, not something else at that place, nothing in use and no work that is only there", async () => {
  const root = await place(), made = new Made(join(root, "made"), { roots: [root] }), now = Date.now();
  const folder = async (name: string, bytes = 1_000) => { const path = join(root, name); await mkdir(path); await writeFile(join(path, "data"), Buffer.alloc(bytes)); return path; };
  const old = await folder("old"), fresh = await folder("fresh"), mine = await folder("mine"), swapped = await folder("swapped"), busy = await folder("忙"), work = await folder("work"), log = join(root, "run.log");
  await writeFile(log, "x");
  for (const path of [old, swapped, busy, work, log]) await made.note({ path, what: basename(path), at: now - 4 * day });
  await made.note({ path: fresh, what: "fresh", at: now - 4 * day }); await made.used(fresh, now - 2 * day);
  // Never recorded: a place outside OpenOx's own, a whole root, a link.
  await symlink(mine, join(root, "link"));
  for (const path of ["/Users/Shared", root, join(root, "link"), join(root, "gone")]) expect(await made.note({ path, what: "no", at: 0 }).then(() => "noted", () => "refused")).toBe("refused");
  // Someone put a folder of their own there since.
  await rm(swapped, { recursive: true }); await folder("swapped");
  const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd: work });
  git("init", "-q"); git("add", "."); git("commit", "-qm", "only here");
  const held = Bun.spawn(["/bin/sleep", "30"], { cwd: busy });
  try {
    const cleared = await made.clear({ now });
    expect(cleared.map(item => item.what).toSorted()).toEqual(["old", "run.log"]);
    expect((await readdir(root)).toSorted()).toEqual(["fresh", "link", "made", "mine", "swapped", "work", "忙"]);
  } finally { held.kill(); await held.exited; }
  // What was swapped isn't OpenOx's any more. The busy one goes next time, what was used a day later.
  expect((await made.clear({ now })).map(item => item.what)).toEqual(["忙"]);
  expect((await made.clear({ now: now + 1.5 * day })).map(item => item.what)).toEqual(["fresh"]);
  expect((await made.list()).map(item => item.what)).toEqual(["work"]);
  expect(existsSync(swapped) && existsSync(mine) && existsSync(work)).toBe(true);
}, 20_000);

/** A program that stands in for one of the system's: `body` is what it does. */
const standIn = async (root: string, name: string, body: string) => { const path = join(root, name); await writeFile(path, `#!/bin/sh\n${body}\n`); await chmod(path, 0o755); return path; };

test("HLT-02b where it can't be told whether something is in use or holds work of its own, it stays; so does work in Git wherever it is: deep inside, on no branch, set aside; and nothing a project's own settings name is run", async () => {
  const root = await place(), folder = join(root, "made"), made = new Made(folder, { roots: [root] }), now = Date.now(), at = now - 4 * day;
  const plainOld = join(root, "plain"); await mkdir(plainOld); await writeFile(join(plainOld, "data"), "x"); await made.note({ path: plainOld, what: "plain", at });
  const fails = await standIn(root, "fails", "exit 1"), hangs = await standIn(root, "hangs", "sleep 30");
  process.env.OX_TEST_HEALTH_TOOL_MS = "300";
  try { for (const tools of [{ lsof: fails }, { find: fails }, { lsof: hangs }, { find: hangs }]) expect(await new Made(folder, { roots: [root], tools }).clear({ now })).toEqual([]); }
  finally { delete process.env.OX_TEST_HEALTH_TOOL_MS; }
  expect(existsSync(plainOld)).toBe(true);
  const git = (cwd: string, ...args: string[]) => { const done = Bun.spawnSync(["git", "-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd }); if (done.exitCode) throw new Error(`${args.join(" ")}: ${done.stderr}`); };
  const server = join(root, "server.git"), first = join(root, "first");
  await mkdir(first); git(root, "init", "-q", "--bare", "-b", "main", server); git(first, "init", "-q", "-b", "main"); await writeFile(join(first, "a"), "a"); git(first, "add", "."); git(first, "commit", "-qm", "one"); git(first, "remote", "add", "origin", server); git(first, "push", "-q", "origin", "main");
  const copy = async (name: string, inside = "") => { const path = join(root, name), where = join(path, inside); await mkdir(where, { recursive: true }); git(root, "clone", "-q", server, join(where, "work")); await made.note({ path, what: name, at }); return join(where, "work"); };
  await copy("pushed");
  const deep = await copy("deep", "a/b/c/d/e/f"); git(deep, "commit", "-q", "--allow-empty", "-m", "only here");
  const loose = await copy("loose"); git(loose, "checkout", "-q", "--detach"); git(loose, "commit", "-q", "--allow-empty", "-m", "only here");
  const aside = await copy("aside"); await writeFile(join(aside, "a"), "changed"); git(aside, "stash", "-q");
  const runs = await copy("runs"); git(runs, "config", "filter.x.clean", `touch ${join(root, "ran")}; cat`); await writeFile(join(runs, ".git/info/attributes"), "* filter=x\n");
  // As after an archive was unpacked: Git looks at each file again, through what its settings name.
  await utimes(join(runs, "a"), new Date(), new Date(Date.now() - 60_000));
  expect((await made.clear({ now })).map(item => item.what).toSorted()).toEqual(["plain", "pushed"]);
  expect([existsSync(join(root, "ran")), ...["deep", "loose", "aside", "runs"].map(name => existsSync(join(root, name)))]).toEqual([false, true, true, true, true]);
}, 40_000);

test("HLT-03 all of it together stays under a limit: over it the longest unused goes first, though not what was used within the hour; what grows at every use goes at once", async () => {
  const root = await place(), made = new Made(join(root, "made"), { roots: [root] }), now = Date.now(), hour = day / 24;
  for (const [name, hours] of [["a", 30], ["b", 20], ["c", 10], ["d", 0.5]] as const) {
    await mkdir(join(root, name)); await writeFile(join(root, name, "data"), Buffer.alloc(400_000));
    await made.note({ path: join(root, name), what: name, at: now - hours * hour });
  }
  expect(await made.clear({ now, limit: 10_000_000 })).toEqual([]);
  expect((await made.clear({ now, limit: 1_000_000 })).map(item => item.what)).toEqual(["a", "b"]);
  expect((await made.clear({ now, limit: 100_000 })).map(item => item.what)).toEqual(["c"]);
  const total = await made.total();
  expect(total).toBeGreaterThan(390_000); expect(total).toBeLessThan(600_000);
  // What has grown since it was last measured counts as what it is now.
  await writeFile(join(root, "d", "data"), Buffer.alloc(2_000_000));
  expect(await made.total(now)).toBeLessThan(600_000);
  expect(await made.total(now + 2 * hour)).toBeGreaterThan(1_900_000);
  await made.forget(join(root, "d"));
  // As the test simulator did: a little more after each use, never less.
  const leak = join(root, "leak"); await mkdir(leak);
  for (let use = 1; use <= 5; use++) { await writeFile(join(leak, `${use}`), Buffer.alloc(300_000)); if (use === 1) await made.note({ path: leak, what: "leak", at: now - 2 * hour }); await made.used(leak, now - 2 * hour + use * 60_000); }
  expect((await made.clear({ now, limit: 10_000_000, leak: 1_000_000 })).map(item => [item.what, item.why])).toEqual([["leak", "grew"]]);
}, 20_000);

test("HLT-03b two programs keep the same record: what one of them has just used isn't cleared by the other, whatever it was doing meanwhile, and nothing they write is lost", async () => {
  const root = await place(), folder = join(root, "made"), script = new Made(folder, { roots: [root] }), now = Date.now(), at = now - 4 * day;
  const old = async (name: string) => { const path = join(root, name); await mkdir(path); await writeFile(join(path, "data"), Buffer.alloc(200_000)); await script.note({ path, what: name, at }); return path; };
  const a = await old("a"), usedAt = async (path: string) => (await script.list()).find(item => item.path === path)?.usedAt;
  // The Host is adding up its size as a script uses it.
  const slow = new Made(folder, { roots: [root], tools: { du: await standIn(root, "du", 'sleep 0.6; exec /usr/bin/du "$@"') } }), adding = slow.kept();
  await Bun.sleep(150); await script.used(a, now); await adding;
  expect([await usedAt(a), await script.clear({ now })]).toEqual([now, []]);
  // Or has chosen it already, and not come to it yet.
  const b = await old("b"), choosing = new Made(folder, { roots: [root], tools: { lsof: await standIn(root, "lsof", 'sleep 0.6; exec /usr/sbin/lsof "$@"') } }).clear({ now });
  await Bun.sleep(150); await script.used(b, now);
  expect([await choosing, existsSync(b), await usedAt(b)]).toEqual([[], true, now]);
  // While it is being cleared nobody else takes it up: whoever wants to waits, and finds it gone.
  const d = await old("d"), clearing = new Made(folder, { roots: [root], tools: { lsof: join(root, "lsof") } }).clear({ now });
  await Bun.sleep(900);
  expect([await script.used(d, now), (await clearing).map(item => item.what)]).toEqual([undefined, ["d"]]);
  const c = await old("c"); await Promise.all(Array.from({ length: 5 }, (_, turn) => new Made(folder, { roots: [root] }).used(c, now + turn)));
  expect([await usedAt(c), (await script.list()).find(item => item.path === c)?.sizes.length, (await readdir(folder)).filter(name => !name.endsWith(".json"))]).toEqual([now + 4, 5, []]);
  // A lock whose program is gone holds nobody up.
  for (const name of (await readdir(folder)).filter(name => name.endsWith(".json"))) await writeFile(join(folder, `${name}.lock`), "999999");
  await script.used(a, now + 20);
  expect(await usedAt(a)).toBe(now + 20);
}, 30_000);

/** `xcrun` as far as the test simulators need it: what `simctl list` says, and erasing. */
async function simulators(root: string, devices: { name: string; udid: string; state: string; bytes: number }[]) {
  const home = join(root, "Devices"), bin = join(root, "bin"), list = join(root, "devices.json");
  await mkdir(bin, { recursive: true });
  for (const { udid, bytes } of devices) { await mkdir(join(home, udid, "data"), { recursive: true }); await writeFile(join(home, udid, "data/posters"), Buffer.alloc(bytes)); }
  await writeFile(list, JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-3": devices.map(({ name, udid, state }) => ({ name, udid, state, isAvailable: true })) } }));
  await writeFile(join(bin, "xcrun"), `#!/bin/sh\necho "$@" >> ${root}/asked\ncase "$2" in list) cat ${list};; erase) rm -rf ${home}/$3/data;; *) exit 1;; esac\n`);
  await chmod(join(bin, "xcrun"), 0o755);
  return { home, xcrun: join(bin, "xcrun"), asked: async () => (await Bun.file(join(root, "asked")).text()).split("\n").filter(line => line.includes("erase")) };
}

test("HLT-04 a test simulator is emptied, not deleted, and only one of OpenOx's own that is shut down; the others aren't touched", async () => {
  const root = await place(), at = [1, 2, 3, 4].map(n => `0000000${n}-0000-4000-8000-000000000000`);
  const fake = await simulators(root, [{ name: "ox-4", udid: at[0]!, state: "Shutdown", bytes: 900_000 }, { name: "ox-1", udid: at[1]!, state: "Booted", bytes: 900_000 }, { name: "CatHome-27", udid: at[2]!, state: "Shutdown", bytes: 900_000 }, { name: "Mine", udid: at[3]!, state: "Shutdown", bytes: 900_000 }]);
  const made = new Made(join(root, "made"), { roots: [root], simulators: fake.home, tools: { xcrun: fake.xcrun } }), now = Date.now();
  await made.note({ simulator: at[0]!, what: "ox-4", at: now - 4 * day }); await made.note({ simulator: at[1]!, what: "ox-1", at: now - 4 * day });
  // Recorded under a name that is another's now.
  await made.note({ simulator: at[3]!, what: "ox-5", at: now - 4 * day });
  // Shut down, but a test run has it: it may be building what it will start there next.
  const { claimSimulator } = await import("../../../setup/scripts/simulator"), release = claimSimulator("ox-4");
  expect([await made.clear({ now }), await fake.asked().catch(() => [])]).toEqual([[], []]);
  release();
  const [cleared, ...more] = await made.clear({ now });
  expect([cleared?.what, cleared!.bytes > 800_000, more]).toEqual(["ox-4", true, []]);
  expect(await fake.asked()).toEqual([`simctl erase ${at[0]}`]);
  expect((await made.list()).find(item => item.what === "ox-4")?.bytes).toBeLessThan(50_000);
  // Emptied, it is nothing to clear again until it has been used.
  expect(await made.clear({ now: now + 10 * day })).toEqual([]);
  await rename(join(root, "bin/xcrun"), join(root, "bin/gone"));
  expect(await made.clear({ now: now + 10 * day })).toEqual([]);
}, 20_000);

test("HLT-05 heavy work is told from the rest: builds, tests, installs, downloads, simulators and video; looking, deleting and small everyday work aren't", async () => {
  const { heavyIn } = await import("../../../../../apps/linux/src/vm/shell-line");
  const heavy = { "npm test": "npm", "cd ~/work && npm run build": "npm", "npm install": "npm", "make -j8": "make", "xcodebuild -scheme App build": "xcodebuild", "cargo build --release": "cargo", "swift build": "swift", "go test ./...": "go", "docker compose up -d": "docker", "xcrun simctl boot ox-4": "the simulator",
    "brew install ffmpeg": "brew", "pip install torch": "pip", "ffmpeg -i a.mov b.mp4": "ffmpeg", "git clone https://example.com/big": "git", "curl -LO https://example.com/a.dmg": "curl", "wget https://example.com/a.zip": "wget", "nice -n 5 make": "make", "ollama pull llama": "ollama", "pytest -q": "pytest", "for i in 1 2; do npm test; done": "npm",
    "npm test # the quick ones": "npm", "npm --prefix ~/work test": "npm", "~/.bun/bin/bun test": "bun", "/Users/ann/.cargo/bin/cargo build": "cargo", "curl -s https://example.com/a.iso > a.iso": "curl", "cd ~/work && ./gradlew build": "gradlew" };
  for (const [line, what] of Object.entries(heavy)) expect([line, heavyIn(line)]).toEqual([line, what]);
  for (const line of ["ls", "df -h", "du -sh ~", "rm -rf build", "git status", "git commit -m 'make it build'", "npm ls", "brew list", "docker ps", "xcrun simctl list", "xcrun simctl erase ox-4", "curl -s https://example.com/api", "echo make", "cp a b", "xcodebuild -version", "cargo --version", "please run npm test", "echo 'unfinished", "echo npm test", "npm view react", "git log --grep 'npm test' # look", "man make", "ls build install"]) expect([line, heavyIn(line)]).toEqual([line, undefined]);
});

test("HLT-05b what a line of the agent's makes is known, so that what is only temporary goes on record; what was there before isn't its own", async () => {
  const { calledIn, leftBy } = await import("../../../../../apps/linux/src/vm/shell-line");
  // What it is called when it is spoken of: its programs, not the folder it goes to first.
  const names = { "cd ~/work && python3 export.py": "python3 export.py", "npm install && npm run build": "npm install && npm run build", "xcodebuild -scheme App build": "xcodebuild App build", "nice -n 5 ffmpeg -i ~/Movies/a.mov b.mp4 2>&1 | tail -3": "ffmpeg a.mov b.mp4",
    "./tools/export.sh --all": "export.sh", "python3 -m http.server": "http.server", "make": "make", "for i in $(seq 9); do ./render $i; done": "render …", "echo 'unfinished business": "echo 'unfinished" };
  for (const [line, name] of Object.entries(names)) expect([line, calledIn(line)]).toEqual([line, name]);
  expect(calledIn(`./${"long".repeat(40)}`)).toHaveLength(60);
  expect(leftBy("mkdir -p /tmp/a/b && cd /tmp/a && git clone https://example.com/x/tool.git && echo x > log.txt")).toEqual({ paths: ["/tmp/a/b", "/tmp/a/tool", "/tmp/a/log.txt"], simulators: [] });
  expect(leftBy("git clone git@example.com:x/tool work", "/tmp")).toEqual({ paths: ["/tmp/work"], simulators: [] });
  expect(leftBy("xcodebuild -scheme App -derivedDataPath /tmp/dd build")).toEqual({ paths: ["/tmp/dd"], simulators: [] });
  expect(leftBy("xcrun simctl create 'Trial phone' com.apple.x; xcrun simctl clone ox-1 Copy")).toEqual({ paths: [], simulators: ["Trial phone", "Copy"] });
  expect([leftBy("ls /tmp"), leftBy("echo x > $F"), leftBy("rm -rf /tmp/a"), leftBy("echo 'unfinished")]).toEqual(Array(4).fill({ paths: [], simulators: [] }));
});

type Told = { chat: number | undefined; note: HealthNote };
/** A Host as far as the rules need it, with the computer doing as each test says. */
async function world(now: Partial<Machine> = {}) {
  const root = await place(), seen: Told[] = [], said: { chat: number; text: string }[] = [], logs: string[] = [], state = { away: 0, working: false, machine: { ...fine, ...now } };
  machine.read = async () => ({ ...state.machine });
  const made = new Made(join(root, "made"), { roots: [root] });
  const host: HealthHost = { away: async () => state.away, working: () => state.working, post: async (chat, note) => { seen.push({ chat, note }); return chat ?? 1; }, say: async (chat, text) => { said.push({ chat, text }); }, changed: () => {}, log: text => { logs.push(text); } };
  const restart = () => new Health(host, made, join(root, "health.json"));
  return { root, made, host, health: restart(), restart, seen, said, logs, state, set: (more: Partial<Machine>) => { Object.assign(state.machine, more); } };
}
const read = machine.read;
const waits = shells.waiting;
afterEach(() => { machine.read = read; shells.waiting = waits; });
const until = async (check: () => boolean, what: string) => { for (const end = Date.now() + 8_000; !check(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`Timed out: ${what}`); };

test("HLT-06 in a bad state heavy work isn't started and the reason is one sentence; anything lighter goes on; in a good state nothing is said; and once they were told, the person's word lets it go on", async () => {
  const w = await world();
  expect([await w.health.hold(7, "r1", "npm test"), await w.health.begin(7, "r1"), w.seen]).toEqual([undefined, undefined, []]);
  w.set({ free: 30 * gb });
  const held = await w.health.hold(7, "r1", "cd ~/work && npm test");
  expect([held?.code, held?.message]).toEqual(["unavailable", "Only 6% of this computer's space is free, so npm test wasn't started."]);
  expect(held?.recovery).toContain("one sentence");
  expect(await w.health.hold(7, "r1", "ls")).toBeUndefined();
  // Said once in a request, as the agent begins to use the computer.
  expect([await w.health.begin(7, "r2"), await w.health.begin(7, "r2")]).toEqual(["Only 6% of this computer's space is free. Heavy work (builds, tests, installs, downloads, simulators) waits.", undefined]);
  // Not in the same request, nor in a chat where nobody was told. Here it was told in the first one, and again as the agent began in the second, which is their answer.
  expect([w.health.goOn(7, "r1"), w.health.goOn(8, "r9")]).toEqual([false, false]);
  expect(w.health.goOn(7, "r2")).toBe(true);
  expect(await w.health.hold(7, "r2", "npm test")).toBeUndefined();
  // They were told about the space, not about a battery that is running out.
  w.set({ battery: { percent: 9, plugged: false } });
  expect((await w.health.hold(7, "r2", "npm test"))?.message).toBe("This computer has 9% battery left and isn't plugged in, so npm test wasn't started.");
  w.set({ battery: fine.battery });
  expect(await w.health.hold(7, "r2", "npm test")).toBeUndefined();
  for (const [more, start] of [[{ free: fine.free, battery: { percent: 12, plugged: false } }, "This computer has 12% battery left and isn't plugged in"], [{ battery: fine.battery, heat: "hot" }, "This computer is very hot"], [{ heat: "ok", memory: "critical" }, "This computer has run out of memory"], [{ memory: "ok", load: 5 }, "This computer is already very busy"]] as const) {
    const each = await world(more as Partial<Machine>);
    expect((await each.health.hold(7, "r1", "make"))?.message).toBe(`${start}, so make wasn't started.`);
  }
  // Told that way is told, though nothing has had to wait yet.
  const first = await world({ free: 30 * gb });
  await first.health.begin(7, "r1");
  expect([first.health.goOn(7, undefined), first.health.goOn(7, "r1"), first.health.goOn(7, "r2"), await first.health.hold(7, "r2", "npm test")]).toEqual([false, false, true, undefined]);
}, 20_000);

test("HLT-07 what the agent started is watched only while it runs, and stopped when it is about to fill the disk or takes the memory; a long job at full load is only mentioned", async () => {
  process.env.OX_TEST_HEALTH_MS = "20";
  try {
    const w = await world({ free: 60 * gb });
    let alive = true, stops = 0;
    const work = (name: string, more: object = {}) => ({ chat: 7, name, pids: async () => alive ? [process.pid] : [], stop: () => { stops++; alive = false; }, usage: async () => ({ memory: 0.02, cores: 0.1 }), ...more });
    const why: unknown[] = [];
    w.health.watch({ ...work("make"), stopped: reason => { why.push(reason); } });
    await Bun.sleep(120);
    w.set({ free: 52 * gb }); await Bun.sleep(120);
    // It wrote 8 GB, and there is room.
    expect([stops, why]).toEqual([0, []]);
    w.set({ free: 40 * gb });
    await until(() => stops === 1, "the stop");
    expect(why).toEqual([{ cause: "space", bytes: 20 * gb }]);
    // Low on space already and not its doing: it goes on.
    alive = true; w.health.watch({ ...work("small"), stopped: reason => { why.push(reason); } });
    await Bun.sleep(120); w.set({ free: 39.5 * gb }); await Bun.sleep(120);
    expect(stops).toBe(1); alive = false;
    await Bun.sleep(60); w.set({ free: 200 * gb, memory: "critical" }); alive = true;
    w.health.watch({ ...work("train.py", { usage: async () => ({ memory: 0.6, cores: 0.5 }) }) });
    await until(() => stops === 2, "the second stop");
    expect(w.seen.map(({ chat, note }) => [chat, note.reason, note.name, note.cause, note.press])).toEqual([[7, "stopped", "train.py", "memory", undefined]]);
    // An hour at full load may be just what was asked for.
    w.set({ memory: "ok" }); alive = true; process.env.OX_TEST_HEALTH_HOUR_MS = "100";
    w.health.watch(work("render", { usage: async () => ({ memory: 0.1, cores: 0.95 }) }));
    await until(() => w.seen.length === 2, "the mention");
    expect([w.seen[1]!.note.reason, w.seen[1]!.note.name, w.seen[1]!.note.press, stops]).toEqual(["long", "render", "stop", 2]);
    await w.health.press(w.seen[1]!.note.id!, "en");
    await until(() => w.seen.length === 3, "that it was stopped");
    expect([stops, w.seen[2]!.note.summary, w.seen[2]!.note.summaryZh, w.seen[2]!.note.press]).toEqual([3, "I stopped render.", "已停下 render。", undefined]);
    // They have just pressed it, so that one needs no notification.
    expect(w.seen.map(({ note }) => answersPress(note))).toEqual([false, false, true]);
    // Ended, nothing looks any more.
    let reads = 0; machine.read = async () => { reads++; return fine; };
    await Bun.sleep(150);
    expect(reads).toBe(0);
  } finally { delete process.env.OX_TEST_HEALTH_MS; delete process.env.OX_TEST_HEALTH_HOUR_MS; }
}, 30_000);

test("HLT-07b what the person said to go on with in spite of little space or memory isn't stopped for just that, but before the disk is full", async () => {
  process.env.OX_TEST_HEALTH_MS = "20";
  try {
    const w = await world({ free: 40 * gb, memory: "critical" });
    let alive = true;
    // Told of both at once, so that one answer is enough.
    expect((await w.health.hold(7, "r1", "make"))?.message).toBe("Only 8% of this computer's space is free, and it has run out of memory, so make wasn't started.");
    expect(w.health.goOn(7, "r2")).toBe(true); expect(await w.health.hold(7, "r2", "make")).toBeUndefined();
    w.health.watch({ chat: 7, name: "make", pids: async () => alive ? [process.pid] : [], stop: () => { alive = false; }, usage: async () => ({ memory: 0.6, cores: 0.1 }) });
    await Bun.sleep(80); w.set({ free: 12 * gb }); await Bun.sleep(120);
    expect([alive, w.seen]).toEqual([true, []]);
    w.set({ free: 4 * gb });
    await until(() => !alive, "the stop");
    await until(() => w.seen.length === 1, "the line");
    expect(w.seen[0]!.note.summary).toBe("I stopped make: it was filling the disk (36 GB so far).");
  } finally { delete process.env.OX_TEST_HEALTH_MS; }
}, 20_000);

test("HLT-07c it says that it stopped something only once that is gone; what can't be stopped is watched on, and so is everything when a line can't be posted; closing ends all of it", async () => {
  process.env.OX_TEST_HEALTH_MS = "20";
  try {
    const w = await world({ free: 60 * gb });
    let alive = true, tries = 0;
    w.health.watch({ chat: 7, name: "make", pids: async () => alive ? [process.pid] : [], stop: async () => { if (++tries < 3) return false; alive = false; return true; }, usage: async () => ({ memory: 0, cores: 0 }) });
    w.set({ free: 40 * gb });
    await until(() => tries === 2, "the second try");
    expect(w.seen).toEqual([]);
    await until(() => w.seen.length === 1, "the line");
    expect([tries, w.seen[0]!.note.reason]).toEqual([3, "stopped"]);
    // The battery's line can't be kept, or a reading fails: the disk is looked at all the same.
    const bad = await world({ free: 60 * gb, battery: { percent: 12, plugged: false } });
    let stopped = 0, going = true, fails = 0;
    const post = bad.host.post; bad.host.post = async (chat, note) => { if (note.reason === "battery") { fails++; throw new Error("No space left on device"); } return post(chat, note); };
    bad.health.watch({ chat: 7, name: "make", pids: async () => going ? [process.pid] : [], stop: () => { stopped++; going = false; }, usage: async () => ({ memory: 0, cores: 0 }) });
    await until(() => fails > 1, "the failing line");
    const read = machine.read; machine.read = async () => { throw new Error("can't be read"); }; await Bun.sleep(80); machine.read = read;
    bad.set({ free: 40 * gb });
    await until(() => stopped === 1, "the stop");
    // Closed with the Host, nothing looks any more.
    const last = await world(); let looks = 0;
    last.health.watch({ chat: 7, name: "make", pids: async () => { looks++; return [process.pid]; }, stop: () => {}, usage: async () => ({ memory: 0, cores: 0 }) });
    await until(() => looks > 1, "a look"); last.health.close(); await Bun.sleep(30); const then = looks; await Bun.sleep(150);
    last.health.plan();
    expect([looks, last.health.planned]).toEqual([then, false]);
  } finally { delete process.env.OX_TEST_HEALTH_MS; }
}, 20_000);

test("HLT-08 it says something only when something is really wrong, once, in one sentence with one button; what OpenOx left behind is cleared by itself while nobody is there", async () => {
  const w = await world({ free: 60 * gb });
  await w.health.check();
  expect(w.seen).toEqual([]);
  // Low on space with nothing of its own to clear: it offers to look.
  w.set({ free: 40 * gb }); await w.health.check(); await w.health.check();
  expect(w.seen.map(({ chat, note }) => [chat, note.reason, note.percent, note.press, note.bytes])).toEqual([[undefined, "space", 8, "look", undefined]]);
  await w.health.press(w.seen[0]!.note.id!, "zh-Hans");
  expect(w.said).toEqual([{ chat: 1, text: "看看这台 Mac 的空间被什么占了，列出可以清的，先别删。" }]);
  // Pressed once, it is done.
  expect(await w.health.press(w.seen[0]!.note.id!, "en").then(() => "again", () => "gone")).toBe("gone");
  // Better, then bad again: that is new.
  w.set({ free: 55 * gb }); await w.health.check(); w.set({ free: 45 * gb }); await w.health.check();
  expect(w.seen).toHaveLength(1);
  w.set({ free: 70 * gb }); await w.health.check();
  const old = join(w.root, "old"); await mkdir(old); await writeFile(join(old, "data"), Buffer.alloc(3_000_000)); await w.made.note({ path: old, what: "test data", at: Date.now() - day });
  process.env.OX_TEST_HEALTH_WORTH = "1000";
  try {
    // Someone is using the computer: it asks with what it would free.
    w.state.away = 60_000; w.set({ free: 45 * gb }); await w.health.check();
    expect([w.seen[1]!.note.press, w.seen[1]!.note.bytes! > 2_900_000, existsSync(old)]).toEqual(["clear", true, true]);
    await w.health.press(w.seen[1]!.note.id!, "en");
    await until(() => w.seen.length === 3, "how it went");
    expect([existsSync(old), w.seen[2]!.note.reason, w.seen[2]!.note.bytes! > 2_900_000, w.seen[2]!.note.press]).toEqual([false, "cleared", true, undefined]);
    // Nobody there: it is cleared without a word, and only what is still wrong afterwards is said.
    w.set({ free: 70 * gb }); await w.health.check();
    await mkdir(old); await writeFile(join(old, "data"), Buffer.alloc(3_000_000)); await w.made.note({ path: old, what: "test data", at: Date.now() - day });
    w.state.away = 0; w.set({ free: 45 * gb });
    const lowRead = machine.read; machine.read = async () => existsSync(old) ? lowRead() : { ...fine, free: 80 * gb };
    await w.health.check();
    expect([existsSync(old), w.seen.length]).toEqual([false, 3]);
    expect(w.logs.some(line => line.includes("cleared") && line.includes("test data"))).toBe(true);
  } finally { delete process.env.OX_TEST_HEALTH_WORTH; }
}, 20_000);

test("HLT-09 a low battery counts only with work left, heat only when it lasts; the button lets the work go on", async () => {
  process.env.OX_TEST_HEALTH_MS = "20"; process.env.OX_TEST_HEALTH_HOT_MS = "150";
  try {
    const w = await world({ battery: { percent: 12, plugged: false } });
    await w.health.check();
    expect(w.seen).toEqual([]);
    // Stopped by the person, or done after all, nothing waits for power.
    await w.health.hold(7, "r1", "make -j8"); await w.health.check(7, true); await w.health.check(7);
    await w.health.hold(7, "r2", "make -j8"); w.set({ battery: fine.battery }); await w.health.hold(7, "r2", "make -j8"); w.set({ battery: { percent: 12, plugged: false } }); await w.health.check(7);
    expect(w.seen).toEqual([]);
    await w.health.hold(7, "r3", "cd ~/work && make -j8"); await w.health.check(7);
    expect(w.seen.map(({ chat, note }) => [chat, note.reason, note.percent, note.press])).toEqual([[7, "battery", 12, "goOn"]]);
    expect([w.seen[0]!.note.summary, w.seen[0]!.note.summaryZh, w.seen[0]!.note.button, w.seen[0]!.note.buttonZh]).toEqual(["Only 12% battery is left, so make hasn't started. Plug in this Mac, or run it as it is.", "电量只剩 12%，make 先没有开始。可以先接上电源，也可以就这样继续。", "Go on now", "现在继续"]);
    await w.health.press(w.seen[0]!.note.id!, "en");
    expect([w.said, await w.health.hold(7, "r2", "make")]).toEqual([[{ chat: 7, text: "Don't wait, go on." }], undefined]);
    // Who said in the chat to go on isn't told the same again by the Host.
    const on = await world({ battery: { percent: 12, plugged: false } });
    let going = true;
    await on.health.hold(7, "r1", "make"); expect(on.health.goOn(7, "r2")).toBe(true);
    on.health.watch({ chat: 7, name: "make", pids: async () => going ? [1] : [], stop: () => {}, usage: async () => ({ memory: 0, cores: 0 }) });
    await Bun.sleep(80); await on.health.check(7); going = false;
    expect(on.seen).toEqual([]);
    // Something of the agent's is running on it: that can be stopped.
    const low = await world({ battery: { percent: 12, plugged: false } });
    let runs = true;
    low.health.watch({ chat: 7, name: "npm run build", pids: async () => runs ? [1] : [], stop: () => { runs = false; }, usage: async () => ({ memory: 0, cores: 0 }) });
    await until(() => low.seen.length === 1, "the battery");
    expect([low.seen[0]!.note.summary, low.seen[0]!.note.summaryZh, low.seen[0]!.note.button, low.seen[0]!.note.buttonZh]).toEqual(["Only 12% battery is left and npm run build is still running. Plug in this Mac, or stop it.", "电量只剩 12%，npm run build 还在跑。请接上电源，或者先停下它。", "Stop it", "停下"]);
    await low.health.press(low.seen[0]!.note.id, "en"); await until(() => low.seen.length === 2, "that it was stopped");
    expect([runs, low.seen[1]!.note.summary]).toEqual([false, "I stopped npm run build."]);
    const hot = await world({ heat: "hot" });
    let alive = true;
    hot.health.watch({ chat: 9, name: "make", pids: async () => alive ? [1] : [], stop: () => {}, usage: async () => ({ memory: 0, cores: 0 }) });
    await Bun.sleep(80); expect(hot.seen).toEqual([]);
    await until(() => hot.seen.length === 1, "the heat");
    await Bun.sleep(200);
    expect(hot.seen.map(({ chat, note }) => [chat, note.reason, note.press])).toEqual([[9, "heat", "stop"]]);
    expect([hot.seen[0]!.note.summary, hot.seen[0]!.note.summaryZh]).toEqual(["This Mac has been very hot for a while, and make is still running.", "这台 Mac 热了好一阵，make 还在跑。"]);
    alive = false;
  } finally { delete process.env.OX_TEST_HEALTH_MS; delete process.env.OX_TEST_HEALTH_HOT_MS; }
}, 20_000);

test("HLT-10 old things are cleared by themselves only while nobody uses the computer and nothing runs; with nothing recorded, no clock runs at all", async () => {
  process.env.OX_TEST_HEALTH_PLAN_MS = "40";
  try {
    const w = await world(), old = join(w.root, "old");
    w.health.plan(); await Bun.sleep(150);
    expect(w.health.planned).toBe(false);
    await mkdir(old); await w.made.note({ path: old, what: "old build", at: Date.now() - 4 * day });
    w.state.away = 30; w.health.plan(); await Bun.sleep(200);
    expect([existsSync(old), w.health.planned]).toEqual([true, true]);
    w.state.away = 0; w.state.working = true; await Bun.sleep(200);
    expect(existsSync(old)).toBe(true);
    w.state.working = false; await until(() => !existsSync(old), "the clearing");
    await until(() => !w.health.planned, "the clock to stop");
    expect(w.seen).toEqual([]);
    // A script puts something on record while the Host does nothing: that is enough for it to go in its time.
    await w.health.start(); await until(() => !w.health.planned, "the clock to stop");
    await mkdir(old); await new Made(join(w.root, "made"), { roots: [w.root] }).note({ path: old, what: "old build", at: Date.now() - 4 * day });
    await until(() => !existsSync(old), "the clearing of what a script noted");
    // Closed in the middle of it, it sets no clock again.
    await mkdir(old); await w.made.note({ path: old, what: "old build", at: Date.now() - 4 * day }); w.state.away = 30;
    w.health.plan(); await Bun.sleep(60); w.health.close();
    await until(() => !w.health.planned, "the clock to stop"); await Bun.sleep(150);
    expect([existsSync(old), w.health.planned]).toEqual([true, false]);
  } finally { delete process.env.OX_TEST_HEALTH_PLAN_MS; }
}, 20_000);

test("HLT-16 clearing may take minutes: the press is answered at once, the line says that it is under way, a second press does nothing, and after a restart it goes on; if it can't, the button is back", async () => {
  process.env.OX_TEST_HEALTH_WORTH = "1000";
  try {
    const w = await world({ free: 45 * gb }), old = join(w.root, "old"), clear = w.made.clear.bind(w.made);
    await mkdir(old); await writeFile(join(old, "data"), Buffer.alloc(3_000_000)); await w.made.note({ path: old, what: "test data", at: Date.now() - day });
    w.state.away = 60_000; await w.health.check();
    const { id } = w.seen[0]!.note;
    expect(await w.health.open()).toEqual({ id });
    // It fails first, as on a disk without any room left.
    w.made.clear = async () => { throw new Error("No space left on device"); };
    await w.health.press(id, "en");
    await until(() => w.logs.some(line => line.includes("No space left")), "the failure");
    expect([await w.health.open(), w.seen.length]).toEqual([{ id }, 1]);
    let begun = 0;
    w.made.clear = async () => { begun++; return new Promise(() => {}); };
    await w.health.press(id, "en");
    await until(() => begun === 1, "the clearing");
    expect([await w.health.open(), existsSync(old)]).toEqual([{ id, busy: true }, true]);
    expect(await w.health.press(id, "en").then(() => "again", () => "gone")).toBe("gone");
    // Nor does a disk without room for its own note keep it from clearing.
    const full = await world({ free: 45 * gb }), his = join(full.root, "his");
    await mkdir(his); await writeFile(join(his, "data"), Buffer.alloc(3_000_000)); await full.made.note({ path: his, what: "test data", at: Date.now() - day });
    full.state.away = 60_000; await full.health.check(); await rm(join(full.root, "health.json"), { force: true }); await mkdir(join(full.root, "health.json"));
    await full.health.press(full.seen[0]!.note.id, "en"); await until(() => full.seen.length === 2, "how it went on a full disk");
    expect([existsSync(his), full.seen[1]!.note.reason]).toEqual([false, "cleared"]);
    // The Host stops in the middle of it, and starts again.
    w.health.close();
    w.made.clear = clear;
    const again = w.restart();
    expect(await again.open()).toEqual({ id, busy: true });
    await again.start();
    await until(() => w.seen.length === 2, "how it went");
    expect([existsSync(old), w.seen[1]!.note.reason, w.seen[1]!.chat, w.seen[1]!.note.bytes! > 2_900_000, await again.open()]).toEqual([false, "cleared", 1, true, undefined]);
    again.close();
  } finally { delete process.env.OX_TEST_HEALTH_WORTH; }
}, 20_000);

test("HLT-17 the space of a simulator comes back minutes after macOS says that it is erased: only then is it said, with what really came back; with nobody there nothing is said about space that is on its way", async () => {
  process.env.OX_TEST_HEALTH_BACK_MS = "40";
  const erases = (w: Awaited<ReturnType<typeof world>>) => {
    const item = { what: "ox-4", simulator: "00000001-0000-4000-8000-000000000000", usedAt: 0, sizes: [], bytes: 100 * gb, why: "unused" as const };
    let erased = false;
    w.made.due = async () => erased ? [] : [item]; w.made.clear = async () => { const items = erased ? [] : [item]; erased = true; return items; };
    return () => erased;
  };
  const told = (w: Awaited<ReturnType<typeof world>>, at: number) => { const { bytes, percent, summary, summaryZh } = w.seen[at]!.note; return { bytes, percent, summary, summaryZh }; };
  try {
    const w = await world({ free: 45 * gb }), begun = erases(w);
    w.state.away = 60_000; await w.health.check();
    const { id } = w.seen[0]!.note;
    await w.health.press(id, "en"); await until(begun, "the clearing");
    for (const free of [60, 90, 90, 90, 90, 120]) { w.set({ free: free * gb }); await Bun.sleep(150); expect([w.seen.length, await w.health.open()]).toEqual([1, { id, busy: true }]); }
    w.set({ free: 144 * gb });
    await until(() => w.seen.length === 2, "how it went");
    expect(told(w, 1)).toEqual({ bytes: 100 * gb, percent: 28, summary: "Cleared 100 GB of OpenOx's old files. 28% of this Mac's space is free now.", summaryZh: "已清掉 OpenOx 的旧文件，空出 100 GB，现在可用空间 28%。" });
    // Files that share their contents take less than they seem to: what is said is what came back, once no more does.
    const less = await world({ free: 45 * gb }), started = erases(less); less.state.away = 60_000; await less.health.check();
    await less.health.press(less.seen[0]!.note.id, "en"); await until(started, "the clearing"); less.set({ free: 105 * gb });
    await until(() => less.seen.length === 2, "how it went with less");
    expect(told(less, 1)).toMatchObject({ bytes: 60 * gb, percent: 21 });
    // It takes longer than anyone waits: what has come back by then, not all of it.
    process.env.OX_TEST_HEALTH_PATIENCE_MS = "300";
    const long = await world({ free: 45 * gb }), working = erases(long); long.state.away = 60_000; await long.health.check();
    await long.health.press(long.seen[0]!.note.id, "en"); await until(working, "the clearing"); long.set({ free: 65 * gb });
    await until(() => long.seen.length === 2, "how it went by then"); delete process.env.OX_TEST_HEALTH_PATIENCE_MS;
    expect(told(long, 1)).toMatchObject({ bytes: 20 * gb, percent: 13 });
    // Something else fills the disk meanwhile: no number, rather than a wrong one.
    const none = await world({ free: 45 * gb }); erases(none); none.state.away = 60_000; await none.health.check();
    await none.health.press(none.seen[0]!.note.id, "en");
    await until(() => none.seen.length === 2, "how it went with none");
    expect(told(none, 1)).toEqual({ bytes: undefined, percent: 9, summary: "Cleared OpenOx's old files. 9% of this Mac's space is free now.", summaryZh: "已清掉 OpenOx 的旧文件，现在可用空间 9%。" });
    // Nobody there.
    const quiet = await world({ free: 45 * gb }), erased = erases(quiet), check = quiet.health.check();
    await until(erased, "the clearing"); await Bun.sleep(60); quiet.set({ free: 90 * gb }); await Bun.sleep(60); quiet.set({ free: 144 * gb });
    await check;
    expect(quiet.seen).toEqual([]);
    // The assistant doesn't wait for all of it, and is told that it goes on.
    const asked = await world({ free: 45 * gb }); erases(asked);
    expect(await asked.health.report(await asked.health.clear({ all: true }, 60))).toMatchObject({ freeSpace: "45 GB (9%)", cleared: [{ what: "ox-4", size: "100 GB" }], stillClearing: true });
    asked.set({ free: 144 * gb });
    expect((await asked.health.report(await asked.health.clear({ all: true }, 50))).stillClearing).toBeUndefined();
  } finally { delete process.env.OX_TEST_HEALTH_BACK_MS; }
}, 30_000);

const desk = { OPENOX_FOLLOW_THROUGH: "1", OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_COMPUTER_TRUST: "1" };
const look: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }];
const line = (text: string): Step[] => [{ name: "ox_computer_act", args: { action: "press", key: "Control+u" } }, { name: "ox_computer_act", args: { action: "type", text } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
const health = (args = ""): Step => ({ name: "execute", args: { source: `return await ox.computer.health({ purpose: "Look"${args} }).then(value => value, error => ({ error: error.message }));` } });

test("HLT-11 on a Host: a heavy line in Terminal waits without a card while the computer isn't up to it, lighter ones run, and the assistant can ask how it is doing; when all is well nothing of this shows", async () => {
  let now: Machine = { ...fine };
  machine.read = async () => ({ ...now });
  shells.waiting = async () => [{ tty: "ttys999", folder: homedir() }];
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    mac.text = "ann@mac ~ % ";
    const well = await ask(f, model, chat, [...look, ...line("npm test"), health()]);
    expect(well.join("\n")).not.toContain('"health"');
    expect(parsed(well.at(-1)!)).toMatchObject({ freeSpace: "200 GB (40%)", battery: "80%, plugged in", memory: "ok", heat: "ok", waits: null, own: { items: [] } });
    const ran = () => mac.did("act").filter(item => item.key === "Enter").length;
    expect(ran()).toBe(1);
    now = { ...fine, free: 30 * gb };
    const low = await ask(f, model, chat, [...look, ...line("npm test"), ...line("df -h"), health(", goOn: true")]);
    expect(parsed(low[0]!).health).toBe("Only 6% of this computer's space is free. Heavy work (builds, tests, installs, downloads, simulators) waits.");
    expect(parsed(low[1]!).health).toBeUndefined();
    expect(low[4]).toContain("Only 6% of this computer's space is free, so npm test wasn't started.");
    expect(low[4]).toContain("Control+u");
    expect([ran(), low[7]!.includes("error")]).toEqual([2, false]);
    // The model can't decide that by itself: they have to have heard of it, and answered.
    expect(parsed(low[8]!).error).toContain("hasn't answered");
    const on = await ask(f, model, chat, [health(", goOn: true"), ...look, ...line("npm test")]);
    expect([parsed(on[0]!).waits, ran()]).toEqual([null, 3]);
    // What a line leaves in a temporary folder is on record, and nothing that was there before or is somewhere else.
    const kept = await place(), here = join(kept, "new"), there = join(kept, "old"); await mkdir(there);
    mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") void mkdir(here, { recursive: true }); };
    await ask(f, model, chat, [...look, ...line(`mkdir -p ${here} ${there} ~/Documents/mine`)]);
    const recorded = await f.until(() => f.host.health!.made.list(), items => items.length > 0);
    expect(recorded.map(item => [item.path, item.what])).toEqual([[here, "Made in a terminal"]]);
    // Nor what stands behind a link put there meanwhile, or came there from elsewhere.
    const theirs = join(kept, "theirs"), link = join(kept, "link"), moved = join(kept, "moved"), was = join(kept, "was"); await mkdir(theirs); await mkdir(was); await Bun.sleep(1_100);
    mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") { mac.before = () => {}; void symlink(theirs, link).then(() => rename(was, moved)); } };
    await ask(f, model, chat, [...look, ...line(`mkdir ${link} ${moved}`)]); await Bun.sleep(3_600);
    expect((await f.host.health!.made.list()).map(item => item.path)).toEqual([here]);
    // Asked to, it clears what is old, not what was just made.
    const old = await place(); await writeFile(join(old, "data"), Buffer.alloc(3_000_000)); await f.host.health!.made.note({ path: old, what: "Old build", at: Date.now() - day });
    const cleared = await ask(f, model, chat, [health(", clear: true")]);
    expect([parsed(cleared[0]!).cleared, existsSync(old), existsSync(here)]).toEqual([[{ what: "Old build", size: "3 MB" }], false, true]);
    // It got hot while they were asked about it.
    now = { ...fine }; const before = ran();
    const late = await turn(f, model, chat, [...look, ...line("npm install left-pad")], ["Approve"], words, () => { now = { ...fine, heat: "hot" }; });
    expect([late.cards.length, late.results.at(-1), ran()]).toEqual([1, expect.stringContaining("This computer is very hot, so npm install left-pad wasn't started."), before]);
    // A run that comes by itself is another request, but nobody's answer.
    now = { ...fine, battery: { percent: 9, plugged: false } };
    expect((await ask(f, model, chat, [...look, ...line("npm test")])).at(-1)).toContain("9% battery left");
    const [task] = await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "Tests", prompt: "Run the tests by yourself.", request: words, frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current" } }]);
    let asked = false;
    model.plan = request => { if (!lastUser(request).includes("Run the tests by yourself.") || asked) return undefined; asked = true; return callTool("execute", { purpose: "Go on", ...health(", goOn: true").args }); };
    await f.json(`/api/schedules/${parsed(task!).id}/run`, "POST");
    const answer = await f.until(async () => model.requests.filter(request => lastUser(request).includes("Run the tests by yourself.")).flatMap(sinceUser).map(message => textOf(message.content)).at(-1), value => value !== undefined);
    expect(answer).toContain("hasn't answered");
  }, desk, { browser: false, name: "computer-health" });
}, 60_000);

test("HLT-12 what the agent started in Terminal is stopped when it fills the disk, also when it won't stop by itself, and the chat says so in one sentence", async () => {
  const { waiting, started, groups } = shells;
  let now: Machine = { ...fine, free: 60 * gb };
  machine.read = async () => ({ ...now });
  process.env.OX_TEST_HEALTH_MS = "50";
  // A program that would go on by itself, in a group of its own, as a shell starts it.
  const program = Bun.spawn(["/usr/bin/python3", "-c", "import os,signal,time; os.setpgid(0,0); signal.signal(signal.SIGINT,signal.SIG_IGN); signal.signal(signal.SIGTERM,signal.SIG_IGN); print('up',flush=True); time.sleep(60)"], { stdin: "ignore", stdout: "pipe" });
  await program.stdout.getReader().read();
  const alive = () => program.exitCode === null && program.signalCode === null;
  shells.waiting = async () => [{ tty: "ttys999", folder: homedir() }];
  shells.started = async tty => ({ running: tty === "ttys999" && alive() ? [{ pid: program.pid, group: program.pid }] : [], ended: !alive() });
  shells.groups = async () => new Set();
  process.env.OX_TEST_HEALTH_STOP_MS = "400";
  try {
    await fixture(async f => {
      const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
      mac.text = "ann@mac ~ % ";
      await turn(f, model, chat, [...look, ...line("python3 make-video.py")], ["Approve once"]);
      await Bun.sleep(3_300);
      expect(alive()).toBe(true);
      now = { ...now, free: 40 * gb };
      await until(() => !alive(), "the program to stop");
      const said = await f.until(async () => (await view(f, chat)).blocks.flatMap((block: any) => block.kind.items ?? []).flatMap((item: any) => item.followThrough ?? []), notes => notes.length > 0);
      expect(said).toMatchObject([{ kind: "health", reason: "stopped", summary: "I stopped python3 make-video.py: it was filling the disk (20 GB so far).", summaryZh: "我停掉了 python3 make-video.py：它一直在写硬盘，已经写了 20 GB。" }]);
      expect(said[0].button).toBeUndefined();
    }, desk, { browser: false, name: "computer-health-stop" });
  } finally { Object.assign(shells, { waiting, started, groups }); delete process.env.OX_TEST_HEALTH_MS; delete process.env.OX_TEST_HEALTH_STOP_MS; if (alive()) program.kill(9); await program.exited; }
}, 60_000);

test.skipIf(process.platform !== "darwin")("HLT-12b in a real shell every part of the agent's line is watched to its end; what someone starts in that tab afterwards is theirs, whatever it does", async () => {
  const { waiting } = shells;
  let now: Machine = { ...fine, free: 60 * gb };
  machine.read = async () => ({ ...now });
  process.env.OX_TEST_HEALTH_MS = "50";
  const terminal = Bun.spawn(["/usr/bin/python3", "-c", "import pty; pty.spawn(['/bin/zsh', '-f', '-i'])"], { stdin: "pipe", stdout: "ignore", stderr: "ignore", env: { PATH: "/usr/bin:/bin", TERM: "xterm" } });
  const write = (text: string) => { terminal.stdin.write(`${text}\n`); terminal.stdin.flush(); };
  try {
    let tty = "";
    for (const end = Date.now() + 10_000; !tty && Date.now() < end; await Bun.sleep(100)) tty = (await waiting(terminal.pid))[0]?.tty ?? "";
    expect(tty).toMatch(/^ttys/);
    shells.waiting = async () => [{ tty, folder: homedir() }];
    const runs = async (seconds: number) => (await new Response(Bun.spawn(["/bin/ps", "-t", tty, "-o", "command="], { stdout: "pipe" }).stdout).text()).split("\n").filter(line => line.trim() === `caffeinate -t ${seconds}`).length;
    const whole = async (read: () => Promise<number>, count: number) => { for (const end = Date.now() + 20_000; await read() !== count && Date.now() < end;) await Bun.sleep(100); return read(); };
    await fixture(async f => {
      const model = await useModel(f), mac = await macApp(f);
      const said = async (chat: number) => (await view(f, chat)).blocks.flatMap((block: any) => block.kind.items ?? []).flatMap((item: any) => item.followThrough?.summary ?? []);
      const run = async (chat: number, text: string) => { mac.text = "ann@mac ~ % "; mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") { mac.before = () => {}; write(text); } }; await ask(f, model, chat, [...look, ...line(text)]); };
      // Something of the person's own is running in the background there, begun just before.
      write("caffeinate -t 90 &"); expect(await whole(() => runs(90), 1)).toBe(1);
      const one = await newChat(f);
      // The first part has to outlast the first look, three seconds in, also on a busy computer.
      await run(one, "caffeinate -t 9 && caffeinate -t 71");
      expect(await whole(() => runs(71), 1)).toBe(1);
      await Bun.sleep(300);
      now = { ...now, free: 40 * gb };
      // The part that runs now is stopped, though it began after the first look.
      expect(await whole(() => runs(71), 0)).toBe(0);
      expect(await runs(90)).toBe(1);
      expect(await f.until(() => said(one), lines => lines.length > 0)).toEqual(["I stopped caffeinate 9 && caffeinate 71: it was filling the disk (20 GB so far)."]);
      // Between two looks the line ends and someone types there: the next look finds something new, and it isn't the agent's.
      process.env.OX_TEST_HEALTH_MS = "2500"; now = { ...now, free: 60 * gb };
      const two = await newChat(f);
      await run(two, "caffeinate -t 1 && caffeinate -t 3");
      await Bun.sleep(3_200);
      expect(await whole(() => runs(3), 0)).toBe(0);
      const before = f.host.computer!.personEpoch;
      mac.send({ type: "local-input" }); write("caffeinate -t 72");
      expect(await f.until(async () => f.host.computer!.personEpoch, epoch => epoch > before)).toBeGreaterThan(before);
      expect(await whole(() => runs(72), 1)).toBe(1);
      now = { ...now, free: 40 * gb };
      await Bun.sleep(3_500);
      expect([await runs(72), await said(two)]).toEqual([1, []]);
      write("\u0003"); expect(await whole(() => runs(72), 0)).toBe(0);
      // A line with one program in it has no second one, whoever begins it.
      now = { ...now, free: 60 * gb };
      const alone = await newChat(f);
      await run(alone, "caffeinate -t 4"); await Bun.sleep(3_200);
      expect(await whole(() => runs(4), 0)).toBe(0);
      write("caffeinate -t 74"); expect(await whole(() => runs(74), 1)).toBe(1);
      now = { ...now, free: 40 * gb };
      await Bun.sleep(3_500);
      expect([await runs(74), await said(alone)]).toEqual([1, []]);
      write("\u0003"); expect(await whole(() => runs(74), 0)).toBe(0);
      // Or the agent's own next line runs there: only that one is stopped, and named.
      now = { ...now, free: 60 * gb }; process.env.OX_TEST_HEALTH_MS = "5000";
      const three = await newChat(f);
      await run(three, "caffeinate -t 1 && caffeinate -t 3");
      await Bun.sleep(3_200);
      expect(await whole(() => runs(3), 0)).toBe(0);
      await run(three, "caffeinate -t 73");
      expect(await whole(() => runs(73), 1)).toBe(1);
      // The first line's watch is the first to look now.
      now = { ...now, free: 40 * gb };
      expect(await whole(() => runs(73), 0)).toBe(0);
      await f.until(() => said(three), lines => lines.length > 0);
      await Bun.sleep(2_800);
      expect(await said(three)).toEqual(["I stopped caffeinate 73: it was filling the disk (20 GB so far)."]);
    }, desk, { browser: false, name: "computer-health-shell" });
  } finally { Object.assign(shells, { waiting }); delete process.env.OX_TEST_HEALTH_MS; terminal.kill(9); await terminal.exited; }
}, 90_000);

test("HLT-13 the line on the phone and the desktop: one sentence and one button that says what it frees; pressed on one device it is done on both, and the next line says how it went", async () => {
  let now: Machine = { ...fine, free: 42 * gb };
  machine.read = async () => ({ ...now });
  process.env.OX_TEST_HEALTH_WORTH = "1000";
  const kept = await place();
  try {
    await fixture(async f => {
      await useModel(f);
      const main = (await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! })).id!, seen = notices(f), mac = await macApp(f);
      await f.json(`/api/conversations/${main}/messages`, "POST", { text: "Good morning" });
      expect((await f.until(() => view(f, main), chat => !chat.busy)).busy).toBe(false);
      mac.idle = 1;
      const zh = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/main" }), en = await f.open(f.mac, 1280, { hash: "#/main" });
      await zh.getByTestId("composer-input").waitFor(); await en.getByTestId("composer-input").waitFor();
      await f.host.health!.check();
      const line = (page: Page) => page.getByTestId("health-note");
      await line(zh).waitFor();
      expect([await line(zh).innerText(), await line(en).innerText()].map(text => text.split("\n").filter(Boolean))).toEqual([["这台 Mac 只剩 8% 的空间了。", "看看是什么占的"], ["Only 8% of this Mac's space is free.", "See what takes it up"]]);
      expect(seen.map(notice => notice.body)).toEqual(["Only 8% of this Mac's space is free."]);
      now = { ...fine }; await f.host.health!.check();
      const old = join(kept, "old"); await mkdir(old); await writeFile(join(old, "data"), Buffer.alloc(90_000_000)); await f.host.health!.made.note({ path: old, what: "Test data", at: Date.now() - day });
      now = { ...fine, free: 42 * gb }; await f.host.health!.check();
      const press = (page: Page) => page.getByTestId("health-press");
      await f.until(() => line(zh).count(), count => count === 2);
      // Only the newest still has its button.
      expect([await press(zh).allInnerTexts(), await press(en).allInnerTexts()]).toEqual([["清掉 OpenOx 的旧测试数据，可空出 90 MB"], ["Clear OpenOx's old test data (90 MB)"]]);
      expect((await press(zh).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shot(zh, "hlt-line-phone-zh-dark"); await shot(en, "hlt-line-desktop-en-light");
      now = { ...fine, free: 160 * gb };
      const { made } = f.host.health!, clear = made.clear.bind(made);
      let go = () => {}; const gate = new Promise<void>(resolve => { go = resolve; });
      made.clear = async limits => { await gate; return clear(limits); };
      await press(zh).click();
      await f.until(async () => [await press(en).innerText(), await press(zh).innerText()].join(), text => text === "Clearing…,正在清理…");
      // While it lasts, every device says so, and there is nothing to press.
      expect([[await press(zh).innerText(), await press(zh).isDisabled()], [await press(en).innerText(), await press(en).isDisabled()], existsSync(old)]).toEqual([["正在清理…", true], ["Clearing…", true], true]);
      await shot(zh, "hlt-clearing-phone-zh-dark"); await shot(en, "hlt-clearing-desktop-en-light");
      go();
      await f.until(() => line(en).count(), count => count === 3);
      expect([existsSync(old), await press(zh).count(), await press(en).count()]).toEqual([false, 0, 0]);
      expect([await line(zh).last().innerText(), await line(en).last().innerText()]).toEqual(["已清掉 OpenOx 的旧文件，空出 90 MB，现在可用空间 32%。", "Cleared 90 MB of OpenOx's old files. 32% of this Mac's space is free now."]);
      await shot(zh, "hlt-cleared-phone-zh-dark"); await shot(en, "hlt-cleared-desktop-en-light");
      expect(seen).toHaveLength(2);
    }, desk, { browser: true, name: "computer-health-page" });
  } finally { delete process.env.OX_TEST_HEALTH_WORTH; }
}, 90_000);

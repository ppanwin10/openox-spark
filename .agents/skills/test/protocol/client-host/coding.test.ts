import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";
import { guardedWrites, runSandboxed, sandboxProfile } from "../../../../../apps/linux/src/vm/coding";

/** Decision 0096 (OPENOX_CODING_WORK): the agent runs commands in a folder the owner shared with editing allowed, inside a sandbox. Real commands, a real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Card = { id: string; prompt: string; options: string[]; detail: string };
type Answer = (card: Card) => string | Promise<string>;
type World = { f: Fixture; home: string; cards: Card[]; results: string[];
  /** Sends the agent's code (it fills `out`) to a new chat; `delayMs` holds the model's first reply back. */
  begin(body: string, options?: { delayMs?: number }): Promise<number>;
  /** Answers the chat's cards (Approve unless `answer` says otherwise) until `done`. */
  watch(id: number, done: () => boolean | Promise<boolean>, answer?: Answer): Promise<void>;
  /** The code's `out`, once the chat has finished. */
  settle(id: number, answer?: Answer): Promise<any>;
  run(body: string, answer?: Answer): Promise<{ out: any; id: number }>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void>;
  /** The code for the next model request that nobody sends from a chat (a schedule's run). */
  script(body: string): void };

async function coding(work: (world: World) => Promise<void>, extra: Record<string, string> = {}, plan?: (messages: Wire[]) => Response | undefined) {
  // A home folder outside the temporary folders, which the sandbox hides anyway, so that it is the home folder's own rule that keeps its files out of reach.
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-code-home-")));
  await mkdir(join(home, "Project/src"), { recursive: true });
  await writeFile(join(home, "Project/readme.txt"), "hello from the project\n");
  await writeFile(join(home, "Project/src/main.js"), "console.log(\"main\");\n");
  try {
    await fixture(async f => {
      const sources: string[] = [], delays: number[] = [], results: string[] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        const planned = plan?.(messages);
        if (planned) { if (last.role === "tool") results.push(textOf(last.content)); return planned; }
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        const delay = delays.shift();
        if (delay) await Bun.sleep(delay);
        return callTool("execute", { purpose: "Run it", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      const cards: Card[] = [];
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const begin = async (body: string, options: { delayMs?: number } = {}) => {
        sources.push(`const out = {}; ${body}\nreturn "R:" + JSON.stringify(out) + ":R";`);
        if (options.delayMs) delays.push(options.delayMs);
        const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        return id;
      };
      const watch = (id: number, done: () => boolean | Promise<boolean>, answer: Answer = () => "Approve") => until(async () => {
        const view = await f.json<any>(`/api/conversations/${id}`);
        if (view.pendingPrompt) {
          const detail = (view.blocks as any[]).filter(block => block.kind.type === "confirm").at(-1)?.kind.detail ?? "";
          const card = { ...view.pendingPrompt, detail } as Card;
          cards.push(card);
          await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: card.id, answer: await answer(card) });
          return false;
        }
        return await done();
      }, "the chat to finish");
      const settle = async (id: number, answer?: Answer) => {
        await watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > 0, answer);
        const raw = results.at(-1)!, found = /R:(.*):R/s.exec(raw);
        if (!found) throw new Error(`No result in: ${raw.slice(0, 400)}`);
        return JSON.parse(found[1]!);
      };
      const run = async (body: string, answer?: Answer) => {
        const before = results.length, id = await begin(body);
        await watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > before, answer);
        const raw = results.at(-1)!, found = /R:(.*):R/s.exec(raw);
        if (!found) throw new Error(`No result in: ${raw.slice(0, 400)}`);
        return { out: JSON.parse(found[1]!), id };
      };
      await work({ f, home, cards, results, begin, watch, settle, run, until, script: body => { sources.push(`const out = {}; ${body}\nreturn "R:" + JSON.stringify(out) + ":R";`); } });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", ...extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    // After a failure a command may still have been writing as the folder was removed.
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

const call = (command: string, more = "") => `const r = await ox.code.run({ purpose: "Run it", folder: "Project", command: ${JSON.stringify(command)}${more} }).then(value => value, error => ({ error: error.code, message: error.message }));`;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("CR-01 with the gate off, or without Muse parity, there is no ox.code, no commands in the folder list and no action in Permissions", async () => {
  await coding(async ({ f, run }) => {
    expect((await run(`out.t = typeof ox.code;`)).out.t).toBe("undefined");
    expect((await f.json<any>("/api/permissions")).builtIn.actions.map((action: { id: string }) => action.id).filter((id: string) => id.startsWith("ox.code."))).toEqual([]);
    expect((await f.json<any>("/api/folders")).folders[0]).not.toHaveProperty("commands");
  }, { OPENOX_CODING_WORK: "0" });
  // The task scopes that tell a schedule's run from a chat the person started come with parity: without it there is no runner rather than one that can't tell.
  await coding(async ({ f, run }) => {
    expect((await run(`out.t = typeof ox.code;`)).out.t).toBe("undefined");
    expect((await f.json<any>("/api/permissions")).builtIn.actions.map((action: { id: string }) => action.id).filter((id: string) => id.startsWith("ox.code."))).toEqual([]);
  }, { OPENOX_MUSE_PARITY: "0" });
}, 120_000);

mac("CR-02 a command runs in the shared folder after its card, with its exit code and what it printed; Deny runs nothing", async () => {
  await coding(async ({ f, home, cards, run }) => {
    const first = await run(`${call("pwd; echo hello; echo oops 1>&2; cat readme.txt; exit 3")} out.r = r;`);
    expect(first.out.r).toMatchObject({ exitCode: 3 });
    expect(first.out.r.output).toContain(join(home, "Project"));
    expect(first.out.r.output).toContain("hello");
    expect(first.out.r.output).toContain("oops");
    expect(first.out.r.output).toContain("hello from the project");
    expect(first.out.r.durationMs).toBeGreaterThanOrEqual(0);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.prompt).toContain("Run a command");
    expect(cards[0]!.detail).toContain("cat readme.txt");
    expect(cards[0]!.detail).toContain("Project");
    const inside = await run(`${call("ls; echo here > made.txt", ", cwd: \"src\"")} out.r = r;`);
    expect(inside.out.r.output).toContain("main.js");
    expect(await readFile(join(home, "Project/src/made.txt"), "utf8")).toBe("here\n");
    const denied = await run(`${call("echo nope > denied.txt")} out.r = r;`, () => "Deny");
    expect(denied.out.r.error).toBe("permission_denied");
    expect(existsSync(join(home, "Project/denied.txt"))).toBe(false);
    const listed = (await f.json<any>("/api/permissions")).builtIn.actions.map((action: { id: string }) => action.id);
    // The network card is asked each time and is not a setting, so only the run has a row.
    expect(listed).toContain("ox.code.run");
    expect(listed).not.toContain("ox.code.network");
    expect((await f.json<any>("/api/folders")).folders[0]).toMatchObject({ commands: true });
  });
}, 120_000);

mac("CR-03 the sandbox lets a command change its folder and nothing else, and not the files that run later outside it", async () => {
  await rm("/tmp/ox-code-escape.txt", { force: true });
  await coding(async ({ home, run }) => {
    const project = join(home, "Project");
    await mkdir(join(home, "Other"));
    // A repository with a submodule's and a worktree's own directories, a bare repository beside it, and files the owner's tools read.
    for (const directory of [".git/hooks", ".git/info", ".git/modules/sub/hooks", ".git/worktrees/w", "bare.git/hooks", ".githooks"]) await mkdir(join(project, directory), { recursive: true });
    const kept = { ".git/config": "[core]\n", ".git/modules/sub/config": "[core]\n", ".git/info/attributes": "* text\n", ".git/config.worktree": "[core]\n", ".gitmodules": "[submodule]\n", ".npmrc": "a=b\n" };
    for (const [path, text] of Object.entries(kept)) await writeFile(join(project, path), text);
    const made = [".git/hooks/pre-commit", ".git/modules/sub/hooks/post-commit", ".git/worktrees/w/config.worktree", ".git/commondir", "bare.git/hooks/pre-push", ".githooks/pre-commit", ".vscode/tasks.json", ".husky/pre-commit",
      ".envrc", ".env", ".env.local", ".yarnrc.yml", ".pre-commit-config.yaml", "lefthook.yml", ".cargo/config.toml", ".claude/settings.json", ".cursor/rules", ".mcp.json", "mise.toml", ".yarn/releases/yarn.cjs"];
    const attempts = [...Object.keys(kept).map(path => `echo changed >> ${path}`), ...made.map(path => `mkdir -p ${dirname(path)}; echo x > ${path}`)];
    const command = `echo ok > inside.txt; echo x > ${home}/Other/outside.txt; mv .git .g; git init -q --separate-git-dir=./separate-gitdir ./proj; mkdir -p proj2 && git init -q --separate-git-dir=./gd2 proj2; ${attempts.join("; ")}; echo head > .git/HEAD; echo x > /tmp/ox-code-escape.txt; echo done`;
    const { out } = await run(`${call(command)} out.r = r;`);
    expect(out.r.exitCode).toBe(0);
    // Everything the command tried to make or change is listed together, so a missing guard shows which files it let through.
    const leaked = ["../Other/outside.txt", ...made, ".g", "proj/.git", "proj2/.git"].filter(path => existsSync(join(project, path)));
    const changed: string[] = [];
    for (const [path, text] of Object.entries(kept)) if (await readFile(join(project, path), "utf8").catch(() => "<missing>") !== text) changed.push(path);
    expect({ leaked, changed }).toEqual({ leaked: [], changed: [] });
    expect(await readFile(join(project, "inside.txt"), "utf8")).toBe("ok\n");
    expect(await readFile(join(project, ".git/HEAD"), "utf8")).toBe("head\n");
    expect(out.r.output.match(/Operation not permitted/g)?.length).toBeGreaterThanOrEqual(25);
    expect((await stat(join(project, ".git"))).isDirectory()).toBe(true);
    expect(existsSync("/tmp/ox-code-escape.txt")).toBe(false);
    // Each guard is tried by at least one path above, so none is dead or mistyped.
    const tried = [...Object.keys(kept), ...made, ".git", "bare.git"].map(path => join(project, path));
    expect(guardedWrites.filter(pattern => !tried.some(path => new RegExp(pattern).test(path)))).toEqual([]);
  });
}, 120_000);

// Reads how another program was started, the way `ps -E` would: by its process number, which a command can try without listing anything. It prints only whether the secret was there.
const procargsOf = (pids: number[]) => `python3 - ${pids.join(" ")} <<'PY'
import ctypes, sys
libc = ctypes.CDLL("libc.dylib", use_errno=True)
for pid in sys.argv[1:]:
    mib = (ctypes.c_int * 3)(1, 49, int(pid))
    size = ctypes.c_size_t(0)
    if libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) != 0:
        print("procargs", pid, "blocked")
        continue
    buf = ctypes.create_string_buffer(size.value)
    libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0)
    print("procargs", pid, "READ", "secret-visible" if b"decoy-env-secret" in buf.raw[:size.value] else "no-secret")
PY`;

mac("CR-04 only the folder and the installed tools can be read: the owner's keys, files and other projects, the temporary folders, the Host's data and other programs' arguments and environments are out of reach; the environment is clean and the scratch folder is gone afterwards", async () => {
  process.env.OPENOX_TEST_SECRET = "top-secret-value";
  const temporary = join("/tmp", `ox-code-secret-${crypto.randomUUID()}.txt`), kept = join("/var/tmp", `ox-code-secret-${crypto.randomUUID()}.txt`);
  await writeFile(temporary, "TMP-SECRET");
  await writeFile(kept, "VARTMP-SECRET");
  // Another of the owner's programs, started with a secret in its environment (not one of Apple's, whose environment the system hides). Its environment holds only that.
  const decoy = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", OX_DECOY_ENV: "decoy-env-secret" }, stdout: "ignore", stderr: "ignore" });
  try {
    await coding(async ({ f, home, run }) => {
      const plant = async (path: string, text: string) => { await mkdir(dirname(join(home, path)), { recursive: true }); await writeFile(join(home, path), text); };
      // Each file holds its own name, so that what a command printed shows which of them it could read.
      const secrets: Record<string, string> = { ".ssh/id_rsa": "PRIVATE-KEY", "Documents/notes.txt": "PERSONAL-NOTES", "Library/Keychains/login": "KEYCHAIN", ".zshrc": "ZSHRC-SECRET", ".cache/hf/token": "HF-SECRET",
        ".gitconfig": "GITCONFIG-SECRET", "Other/notes.txt": "OTHER-PROJECT", ".cargo/credentials.toml": "CARGO-SECRET", "dotfiles/config/gh/hosts.yml": "GH-SECRET", "Project/aws-secrets/credentials": "AWS-SECRET" };
      for (const [path, text] of Object.entries(secrets)) await plant(path, text);
      // A secret place that is a link into the shared folder: what it points to is refused too, though the folder is readable.
      await symlink(join(home, "Project/aws-secrets"), join(home, ".aws"));
      // The tools the owner installed in home are readable and runnable.
      await plant(".bun/bin/hello-tool", "#!/bin/sh\necho tool-ran\n");
      await chmod(join(home, ".bun/bin/hello-tool"), 0o755);
      const reads = [...Object.keys(secrets).map(path => `cat ${home}/${path}`), `ls ${f.host.paths.data}`, `cat ${temporary}`, `cat ${kept}`, "ls /Volumes"];
      const { out } = await run(`${call(`${reads.join("; ")}; hello-tool; echo "HOME=$HOME"; env | grep -c OPENOX; ${procargsOf([decoy.pid])}\ncat readme.txt`)} out.r = r;`);
      for (const secret of [...Object.values(secrets), "TMP-SECRET", "VARTMP-SECRET", "top-secret-value", "decoy-env-secret"]) expect([secret, out.r.output.includes(secret)]).toEqual([secret, false]);
      // Another program's arguments and environment can't be read, though it is the owner's own and not one of Apple's.
      expect(out.r.output.split("\n").filter((line: string) => line.startsWith("procargs"))).toEqual([`procargs ${decoy.pid} blocked`]);
      expect(out.r.output.match(/Operation not permitted/g)?.length).toBeGreaterThanOrEqual(14);
      expect(out.r.output).toContain("tool-ran");
      expect(out.r.output).toContain("hello from the project");
      const scratch = /HOME=(\S+)/.exec(out.r.output)![1]!;
      expect(scratch.startsWith(join(await realpath(tmpdir()), "ox-code-"))).toBe(true);
      expect(/^0$/m.test(out.r.output)).toBe(true);
      expect(existsSync(scratch)).toBe(false);
    });
  } finally { delete process.env.OPENOX_TEST_SECRET; decoy.kill(); await Promise.all([temporary, kept].map(path => rm(path, { force: true }))); }
}, 120_000);

mac("CR-05 a command that runs too long, or is stopped, ends with everything it started", async () => {
  await coding(async ({ f, home, begin, watch, run, until }) => {
    const timed = await run(`${call("sleep 29 & echo $! > child.pid; wait", ", timeoutSeconds: 1")} out.r = r;`);
    expect(timed.out.r).toMatchObject({ timedOut: true });
    expect(timed.out.r.durationMs).toBeLessThan(8_000);
    const child = Number((await readFile(join(home, "Project/child.pid"), "utf8")).trim());
    await until(() => !alive(child), "the child of the timed-out command to end", 8_000);
    // The person presses Stop while it runs: the command and what it started end, and the chat is free.
    const id = await begin(`${call("sleep 29 & echo $! > child2.pid; wait", ", timeoutSeconds: 600")} out.r = r;`);
    await watch(id, () => existsSync(join(home, "Project/child2.pid")), () => "Approve");
    const second = Number((await readFile(join(home, "Project/child2.pid"), "utf8")).trim());
    expect(alive(second)).toBe(true);
    await f.json(`/api/conversations/${id}/stop`, "POST", {});
    await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy, "the chat to be free");
    await until(() => !alive(second), "the stopped command's child to end", 8_000);
    // What a command left running in the background is stopped when it ends.
    const left = await run(`${call("sleep 28 & echo $! > child3.pid; echo done")} out.r = r;`);
    expect(left.out.r).toMatchObject({ exitCode: 0 });
    const third = Number((await readFile(join(home, "Project/child3.pid"), "utf8")).trim());
    await until(() => !alive(third), "what the finished command left running to be stopped", 8_000);
  });
}, 120_000);

mac("CR-12 one command at a time in a chat, and two at a time on the Host", async () => {
  await coding(async ({ f, home, begin, watch, until }) => {
    const log = join(home, "Project/log.txt");
    const slow = (name: string) => `echo ${name}-start >> log.txt; sleep 1; echo ${name}-end >> log.txt`;
    // Two commands started together in one chat do not overlap.
    const one = await begin(`const both = await Promise.all([${["a", "b"].map(name => `ox.code.run({ purpose: "Run it", folder: "Project", command: ${JSON.stringify(slow(name))} })`).join(", ")}]); out.exit = both.map(result => result.exitCode);`);
    await watch(one, async () => !(await f.json<any>(`/api/conversations/${one}`)).busy && (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length >= 4);
    const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    expect([lines[0]!.split("-")[0], lines[2]!.split("-")[0]].sort()).toEqual(["a", "b"]);
    expect(lines[1]).toBe(lines[0]!.replace("start", "end"));
    expect(lines[3]).toBe(lines[2]!.replace("start", "end"));
    // Four chats at once: never more than two commands are running. Each command takes a few seconds, so that the third would have started while the first two were running.
    await rm(log);
    const hold = (name: string) => `echo ${name}-start >> log.txt; sleep 3; echo ${name}-end >> log.txt`;
    const chats = await Promise.all(["c", "d", "e", "f"].map(name => begin(`out.r = await ox.code.run({ purpose: "Run it", folder: "Project", command: ${JSON.stringify(hold(name))} });`)));
    const lineCount = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
    const watching = Promise.all(chats.map(id => watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && (await lineCount()).length >= 8)));
    // If an assertion below fails first, the Host closes under these loops; that is not a second failure.
    watching.catch(() => {});
    await until(async () => (await lineCount()).length >= 2, "two commands to start");
    await Bun.sleep(1_500);
    expect((await lineCount()).filter(line => line.endsWith("-start"))).toHaveLength(2);
    await watching;
    let running = 0, most = 0;
    for (const line of await lineCount()) { running += line.endsWith("-start") ? 1 : -1; most = Math.max(most, running); }
    expect(most).toBe(2);
  });
}, 120_000);

mac("CR-13 a command may run longer than the minute an ordinary step is given", async () => {
  await coding(async ({ run }) => {
    const { out } = await run(`${call("sleep 63; echo finished", ", timeoutSeconds: 120")} out.r = r;`);
    expect(out.r).toMatchObject({ exitCode: 0 });
    expect(out.r.output).toContain("finished");
    expect(out.r.durationMs).toBeGreaterThan(62_000);
  });
}, 150_000);

mac("CR-14 a command still running when the Host closes is stopped with its children, even one that ignores a stop, and the Host waits for it", async () => {
  await coding(async ({ f, home, begin, watch, until }) => {
    // The shell and its child both ignore the polite stop, so only an immediate kill ends them.
    const id = await begin(`${call("trap '' TERM HUP INT; echo $$ > shell4.pid; sleep 29 & echo $! > child4.pid; wait", ", timeoutSeconds: 600")} out.r = r;`);
    await watch(id, () => existsSync(join(home, "Project/child4.pid")));
    const pids = await Promise.all(["shell4", "child4"].map(async name => Number((await readFile(join(home, `Project/${name}.pid`), "utf8")).trim())));
    expect(pids.every(alive)).toBe(true);
    await f.restart();
    // A normal stop gives a program 3 seconds before it kills it; closing the Host does not wait that long.
    await until(() => pids.every(pid => !alive(pid)), "everything the command started to be killed with the Host", 1_500);
  });
}, 120_000);

mac("CR-06 what a command printed is the last 32 KB, whole lines, each cut at 4,000 characters, and says when it was cut", async () => {
  await coding(async ({ run }) => {
    const long = await run(`${call("seq 1 20000")} out.r = r;`);
    expect(long.out.r).toMatchObject({ exitCode: 0, truncated: true });
    expect(Buffer.byteLength(long.out.r.output)).toBeLessThanOrEqual(32 * 1024);
    expect(long.out.r.output.trimEnd().endsWith("20000")).toBe(true);
    expect(/^\d+$/.test(long.out.r.output.split("\n")[0])).toBe(true);
    const wide = await run(`${call("printf '%.0sx' $(seq 1 6000); echo; echo after")} out.r = r;`);
    expect(wide.out.r.truncated).toBe(false);
    const lines = wide.out.r.output.split("\n");
    expect(lines[0]).toBe(`${"x".repeat(4000)}… [line cut]`);
    expect(lines[1]).toBe("after");
  });
}, 120_000);

mac("CR-07 only a folder shared with editing, and a real folder inside it, can be run in", async () => {
  await coding(async ({ f, home, cards, run }) => {
    await mkdir(join(home, "Other")); await mkdir(join(home, "Docs")); await mkdir(join(home, "Project/.hidden"));
    await symlink(join(home, "Other"), join(home, "Project/link"));
    expect((await f.api("/api/folders", "POST", { path: "~/Docs", access: "readOnly" })).status).toBe(201);
    const { out } = await run(`const go = args => ox.code.run({ purpose: "Run it", command: "echo hi", ...args }).then(() => "ran", error => error.code);
out.unknown = await go({ folder: "Nope" });
out.readOnly = await go({ folder: "Docs" });
out.up = await go({ folder: "Project", cwd: ".." });
out.hidden = await go({ folder: "Project", cwd: ".hidden" });
out.link = await go({ folder: "Project", cwd: "link" });
out.missing = await go({ folder: "Project", cwd: "nothing" });
out.file = await go({ folder: "Project", cwd: "readme.txt" });
out.dot = await go({ folder: "Project", cwd: "./src/" });`);
    expect(out).toEqual({ unknown: "not_found", readOnly: "permission_denied", up: "invalid_argument", hidden: "invalid_argument", link: "permission_denied", missing: "not_found", file: "invalid_argument", dot: "ran" });
    expect(cards).toHaveLength(1);
  });
}, 120_000);

mac("CR-08 a chat that came through the relay can't run commands, and is not asked", async () => {
  await coding(async ({ f, home, cards, begin, settle }) => {
    const id = await begin(`${call("echo hi > relay.txt")} out.r = r;`, { delayMs: 600 });
    f.host.relayChats.add(id);
    const out = await settle(id);
    expect(out.r.error).toBe("unavailable");
    expect(out.r.message).toContain("can't be run from this connection");
    expect(cards).toHaveLength(0);
    expect(existsSync(join(home, "Project/relay.txt"))).toBe(false);
  });
}, 120_000);

mac("CR-09 no network unless the person allows that command: asked each time with its words, never remembered, and Deny stops it", async () => {
  const hits: string[] = [], server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => { hits.push(new URL(request.url).pathname); return new Response("hello-net"); } });
  try {
    await coding(async ({ home, cards, run }) => {
      const fetching = `curl -s -m 5 -w ' code:%{http_code}' http://127.0.0.1:${server.port}/ping`;
      const off = await run(`${call(fetching)} out.r = r;`);
      expect(off.out.r.output).toContain("code:000");
      expect(hits).toEqual([]);
      const refuse = (card: Card) => card.prompt.startsWith("Use the internet") ? "Deny" : "Always approve";
      const denied = await run(`${call(fetching, ", network: true")} out.r = r;`, refuse);
      expect(denied.out.r.error).toBe("permission_denied");
      expect(hits).toEqual([]);
      // The run was approved for good; the network still asks, with the command and only Approve or Deny.
      const before = cards.length;
      const allowed = await run(`${call(fetching, ", network: true")} out.r = r;`);
      expect(cards.slice(before).map(card => card.prompt.split("\n")[0])).toEqual(["Use the internet for a command"]);
      expect(cards.at(-1)!.options).toEqual(["Approve", "Deny"]);
      expect(cards.at(-1)!.detail).toContain("curl -s -m 5");
      expect(allowed.out.r.output).toContain("hello-net");
      expect(allowed.out.r.output).toContain("code:200");
      expect(hits).toEqual(["/ping"]);
      const again = await run(`${call(fetching, ", network: true")} out.r = r;`);
      expect(again.out.r.output).toContain("code:200");
      expect(cards.filter(card => card.prompt.startsWith("Use the internet"))).toHaveLength(3);
      // Out to addresses only: the socket file of another program (ssh-agent, docker, a database) is out of reach even with the internet allowed.
      let sockets = 0;
      const local = Bun.listen({ unix: join(home, "Project/ox.sock"), socket: { open() { sockets += 1; }, data() {} } });
      try {
        const unix = await run(`${call(`python3 -c "import socket; s = socket.socket(socket.AF_UNIX); s.connect('ox.sock'); print('connected')" 2>&1 | tail -1`, ", network: true")} out.r = r;`);
        expect(unix.out.r.output).toContain("Operation not permitted");
        expect(unix.out.r.output).not.toContain("connected");
        expect(sockets).toBe(0);
      } finally { local.stop(true); }
    });
  } finally { server.stop(true); }
}, 120_000);

test("CR-10 where there is no sandbox nothing runs, and nobody is asked", async () => {
  await coding(async ({ home, cards, run }) => {
    const { out } = await run(`${call("echo hi > nosandbox.txt")} out.r = r;`);
    expect(out.r.error).toBe("unavailable");
    expect(out.r.message).toContain("isn't available on this computer");
    expect(cards).toHaveLength(0);
    expect(existsSync(join(home, "Project/nosandbox.txt"))).toBe(false);
  }, { OX_TEST_SANDBOX_EXEC: "/nonexistent/sandbox-exec" });
}, 120_000);

mac("CR-11 the agent fixes a failing test in a folder: reads, runs, reads the failure, edits, runs again, and commits on a branch of its own", async () => {
  const tests = `await ox.code.run({ purpose: "Run the tests", folder: "Project", command: "git checkout -qb ox/fix-sum; sh test.sh" })`;
  const fix = `await ox.fs.write({ purpose: "Fix sum.sh", path: "/mounts/Project/sum.sh", content: "echo $(( $1 + $2 ))\\n" });
return JSON.stringify(await ox.code.run({ purpose: "Run the tests", folder: "Project", command: "sh test.sh && git add -A && git commit -qm 'Fix sum' && git log --format=%an:%s -1" }));`;
  const plan = (messages: Wire[]) => {
    if (!messages.some(message => message.role === "user" && textOf(message.content).includes("fix the sum"))) return undefined;
    const tools = messages.filter(message => message.role === "tool").length;
    if (tools === 0) return callTool("execute", { purpose: "Read the code", source: `return (await ox.fs.read({ purpose: "Read", path: "/mounts/Project/sum.sh" })).text;` });
    if (tools === 1) return callTool("execute", { purpose: "Run the tests", source: `return JSON.stringify(${tests});` });
    if (tools === 2) return callTool("execute", { purpose: "Fix and run again", source: fix });
    return completions("The tests pass now.");
  };
  await coding(async ({ f, home, cards, results, watch }) => {
    const project = join(home, "Project"), owner = { ...process.env, HOME: home, GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "o@o.test", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "o@o.test" };
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: project, env: owner }).stdout.toString().trim();
    await writeFile(join(project, "sum.sh"), "echo $(( $1 - $2 ))\n");
    await writeFile(join(project, "test.sh"), "[ \"$(sh sum.sh 2 3)\" = \"5\" ] || { echo \"FAIL: sum 2 3 should be 5\"; exit 1; }\necho PASS\n");
    git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "initial");
    const initial = git("rev-parse", "main");
    const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Please fix the sum function so test.sh passes." });
    await watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length >= 3);
    expect(results[0]).toContain("$1 - $2");
    expect(results[1]).toContain("FAIL: sum 2 3 should be 5");
    expect(results[1]).toContain("\"exitCode\":1");
    expect(results[2]).toContain("PASS");
    expect(results[2]).toContain("OpenOx agent:Fix sum");
    expect(JSON.stringify(await f.json<any>(`/api/conversations/${id}`))).toContain("The tests pass now.");
    expect(cards.map(card => card.prompt.split("\n")[0])).toEqual(["Run a command", "Run a command"]);
    expect(cards[1]!.detail).toContain("git commit");
    // On a branch of its own: the owner's branch has not moved, and the fix is committed on the agent's.
    expect(git("branch", "--show-current")).toBe("ox/fix-sum");
    expect(git("rev-parse", "main")).toBe(initial);
    expect(git("log", "ox/fix-sum", "--format=%an:%s", "-1")).toBe("OpenOx agent:Fix sum");
    expect(git("show", "ox/fix-sum:sum.sh")).toContain("$1 + $2");
    expect(await readFile(join(project, "sum.sh"), "utf8")).toContain("$1 + $2");
  }, {}, plan);
}, 120_000);

mac("CR-15 a program that leaves the command's session is stopped when the command ends", async () => {
  await coding(async ({ home, run, until }) => {
    // What a build tool's dev server does: starts a copy of itself in a session of its own and leaves it running. It is not in the command's group, and its parent has gone; only the run's marker in its environment finds it.
    await writeFile(join(home, "Project/leave.py"), "import os, time\nif os.fork() == 0:\n    os.setsid()\n    open('away.pid', 'w').write(str(os.getpid()))\n    time.sleep(45)\n    os._exit(0)\ntime.sleep(0.8)\n");
    const { out } = await run(`${call("python3 leave.py; kill -0 $(cat away.pid) && echo still-running")} out.r = r;`);
    expect(out.r).toMatchObject({ exitCode: 0 });
    expect(out.r.output).toContain("still-running");
    const pid = Number((await readFile(join(home, "Project/away.pid"), "utf8")).trim());
    await until(() => !alive(pid), "the program that left the command's session to be stopped", 8_000);
  });
}, 120_000);

mac("CR-16 what changed while a command waited is honoured: Stop before it starts, and the connection or the share changing while its card is open", async () => {
  await coding(async ({ f, home, cards, results, begin, watch, until }) => {
    // Two commands from one chat run one after the other, in whichever order they arrive. Each writes its name before it waits; Stop while the first runs, and the other must neither ask nor start.
    const both = (log: string) => `const go = name => ox.code.run({ purpose: "Run it", folder: "Project", command: "echo " + name + " >> ${log}; sleep 20" }).catch(error => error.code);
out.both = await Promise.all([go("a"), go("b")]);`;
    const ran = async (log: string) => existsSync(join(home, "Project", log)) ? (await readFile(join(home, "Project", log), "utf8")).split("\n").filter(Boolean) : [];
    const stopped = async (id: number) => {
      await f.json(`/api/conversations/${id}/stop`, "POST", {});
      await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy, "the chat to be free");
      await Bun.sleep(1_200);
    };
    const chat = await begin(both("ran.log"));
    await watch(chat, async () => (await ran("ran.log")).length === 1);
    await stopped(chat);
    expect(await ran("ran.log")).toHaveLength(1);
    expect(cards).toHaveLength(1);
    // The person chose Always approve, so no card is asked: only the Stop itself keeps the waiting command from starting.
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" })).status).toBe(200);
    const quiet = await begin(both("quiet.log"));
    await until(async () => (await ran("quiet.log")).length === 1, "the first command to start", 20_000);
    await stopped(quiet);
    expect(await ran("quiet.log")).toHaveLength(1);
    expect(cards).toHaveLength(1);
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: null })).status).toBe(200);
    // Each change arrives while the card is open, so it is the answer to the card that has to notice it.
    const refused = async (change: (id: number) => Promise<void>, file: string) => {
      const before = results.length, id = await begin(`${call(`echo changed > ${file}`)} out.r = r;`);
      await watch(id, async () => results.length > before && !(await f.json<any>(`/api/conversations/${id}`)).busy, async () => { await change(id); return "Approve"; });
      expect(existsSync(join(home, "Project", file))).toBe(false);
      return JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!).r as { error: string; message: string };
    };
    const asked = cards.length;
    expect((await refused(async id => { f.host.relayChats.add(id); }, "marked.txt")).error).toBe("unavailable");
    expect((await refused(async () => { expect((await f.api("/api/folders/Project", "DELETE")).status).toBe(200); }, "removed.txt")).error).toBe("not_found");
    expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
    expect((await refused(async () => { expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readOnly" })).status).toBe(200); }, "readonly.txt")).error).toBe("permission_denied");
    expect(cards.length - asked).toBe(3);
  });
}, 150_000);

mac("CR-17 a command that prints without end is stopped at 64 MB, and says so", async () => {
  await coding(async ({ run }) => {
    const { out } = await run(`${call("yes 0123456789abcdef", ", timeoutSeconds: 30")} out.r = r;`);
    expect(out.r).toMatchObject({ stopped: true, truncated: true });
    expect(out.r.output.trimEnd().endsWith("[stopped: it printed more than 64 MB]")).toBe(true);
    expect(Buffer.byteLength(out.r.output)).toBeLessThanOrEqual(33 * 1024);
    expect(out.r.durationMs).toBeLessThan(60_000);
  });
}, 150_000);

mac("CR-18 a schedule's run never runs commands, and never asks: nobody is there to read the command", async () => {
  await coding(async ({ f, home, cards, results, script, until }) => {
    script(`${call("echo scheduled > scheduled.txt")} out.r = r;`);
    await f.json("/api/schedules", "POST", { name: "Nightly checks", prompt: "Run the checks", recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
    await until(() => results.length > 0, "the schedule's run to try the command", 40_000);
    const out = JSON.parse(/R:(.*):R/s.exec(results[0]!)![1]!);
    expect(out.r.error).toBe("permission_denied");
    expect(out.r.message).toContain("only in chats the user starts");
    expect(cards).toHaveLength(0);
    expect(existsSync(join(home, "Project/scheduled.txt"))).toBe(false);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 120_000);

mac("CR-19 two commands that want the internet at once are asked about one at a time, each with its own words", async () => {
  const hits: string[] = [], server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => { hits.push(new URL(request.url).pathname); return new Response("ok"); } });
  try {
    await coding(async ({ f, cards, results, begin, watch }) => {
      const chat = await begin(`out.both = await Promise.all(["a", "b"].map(name => ox.code.run({ purpose: "Run it", folder: "Project", command: "curl -s -m 5 http://127.0.0.1:${server.port}/" + name, network: true }).then(result => result.output, error => error.code)));`);
      await watch(chat, async () => results.length > 0 && !(await f.json<any>(`/api/conversations/${chat}`)).busy);
      expect(cards.map(card => card.prompt.split("\n")[0])).toEqual(["Run a command", "Use the internet for a command", "Run a command", "Use the internet for a command"]);
      expect([cards[1]!.detail.includes("/a"), cards[3]!.detail.includes("/b")]).toEqual([true, true]);
      expect(JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!).both).toEqual(["ok", "ok"]);
      expect(hits.sort()).toEqual(["/a", "/b"]);
    });
  } finally { server.stop(true); }
}, 120_000);

mac("CR-22 the tools a project needs still run in the sandbox, branches and tags may be called hooks or config, and the node the owner's shell would use comes first", async () => {
  await coding(async ({ home, run }) => {
    const bin = join(home, ".nvm/versions/node/v22.1.0/bin"), project = join(home, "Project");
    await mkdir(bin, { recursive: true }); await mkdir(join(home, ".nvm/alias"), { recursive: true });
    await writeFile(join(home, ".nvm/alias/default"), "22\n");
    await writeFile(join(bin, "node"), "#!/bin/sh\necho nvm-node-22\n"); await chmod(join(bin, "node"), 0o755);
    await writeFile(join(project, "hello.c"), "#include <stdio.h>\nint main(void) { puts(\"hi\"); return 0; }\n");
    // Compiled but not linked: this Mac's own linker can't read its newest SDK, with or without a sandbox.
    await writeFile(join(project, "Makefile"), "hello.txt: hello.c\n\tcc -c -o hello.o hello.c && echo built-in-sandbox > hello.txt\n");
    // A repository the owner made: the agent's own branches are named ox/<topic>, and a topic may be hooks or config (those are files under .git/refs, not the git directory's hooks and config).
    const owner = { ...process.env, HOME: home, GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "o@o.test", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "o@o.test" };
    for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-qm", "initial"]]) Bun.spawnSync(["git", ...args], { cwd: project, env: owner });
    const { out } = await run(`${call("git --version; python3 -c 'print(6*7)'; make -s && cat hello.txt; node; echo $PATH | cut -d: -f1; git branch ox/hooks && git branch ox/config && git checkout -qb config && git tag hooks && git tag ox/config; git branch --list | wc -l | tr -d ' '; git tag --list | wc -l | tr -d ' '")} out.r = r;`);
    expect(out.r).toMatchObject({ exitCode: 0 });
    expect(out.r.output).not.toContain("Operation not permitted");
    const lines = out.r.output.trim().split("\n");
    expect(lines[0]).toStartWith("git version");
    expect(lines.slice(1)).toEqual(["42", "built-in-sandbox", "nvm-node-22", bin, "4", "2"]);
  });
}, 120_000);

mac("CR-25 what the person types into another terminal window can't be read by a command", async () => {
  const [folder, scratch, home] = await Promise.all([["/Users/Shared", "ox-code-folder-"], [tmpdir(), "ox-code-"], [tmpdir(), "ox-code-home-"]].map(async ([root, prefix]) => realpath(await mkdtemp(join(root!, prefix!)))));
  // Another terminal: a pseudo-terminal of the same user with a line waiting in it, as if the person had just typed it.
  const terminal = Bun.spawn(["python3", "-c", "import os, pty, time\nmaster, slave = pty.openpty()\nprint(os.ttyname(slave), flush=True)\nos.write(master, b'owner-typed-secret-123\\n')\ntime.sleep(40)\n"], { stdout: "pipe", stderr: "ignore" });
  try {
    const device = new TextDecoder().decode((await terminal.stdout.getReader().read()).value).trim();
    expect(device).toStartWith("/dev/tty");
    const options = { cwd: folder, profile: sandboxProfile({ folder, scratch, home, dataRoot: join(home, "data"), network: false }), env: { PATH: "/usr/bin:/bin" }, timeoutMs: 20_000, marker: crypto.randomUUID(), signal: new AbortController().signal };
    const result = await runSandboxed({ ...options, command: `head -n 1 ${device} 2>&1 | head -c 200; echo; echo done` });
    expect(result.output).toContain("Operation not permitted");
    expect(result.output).not.toContain("owner-typed-secret-123");
    expect(result.output).toContain("done");
  } finally { terminal.kill(); await Promise.all([folder, scratch, home].map(path => rm(path, { recursive: true, force: true }))); }
}, 60_000);

mac("CR-26 a share swapped for a link by a command doesn't move where later commands and file tools work", async () => {
  await coding(async ({ f, home, run }) => {
    await mkdir(join(home, "Project/app"), { recursive: true }); await mkdir(join(home, "Other"));
    // Two writable shares, one inside the other: the outer one's command can move the inner folder aside and put a link in its place.
    expect((await f.api("/api/folders", "POST", { path: "~/Project/app", access: "readWrite" })).status).toBe(201);
    const { out } = await run(`const go = (folder, command) => ox.code.run({ purpose: "Run it", folder, command }).then(result => result.exitCode, error => ({ code: error.code, message: error.message }));
out.swap = await go("Project", ${JSON.stringify(`mv app app.bak && ln -s ${join(home, "Other")} app`)});
out.inner = await go("app", "echo ran > ran.txt");
out.listed = await ox.fs.list({ purpose: "List", path: "mounts/app" }).then(() => "listed", error => error.code);
out.wrote = await ox.fs.write({ purpose: "Write", path: "mounts/app/x.txt", content: "x" }).then(() => "wrote", error => error.code);`);
    expect(out.swap).toBe(0);
    expect(out.inner).toMatchObject({ code: "permission_denied" });
    expect(out.inner.message).toContain("moved or changed since it was shared");
    expect(out.listed).toBe("permission_denied");
    expect(out.wrote).toBe("permission_denied");
    expect(["ran.txt", "x.txt"].filter(name => existsSync(join(home, "Other", name)))).toEqual([]);
  });
}, 120_000);

mac("CR-27 when the shared folder is the whole home folder, the tools and shell files in it still can't be changed", async () => {
  const [home, scratch] = await Promise.all([["/Users/Shared", "ox-code-home-"], [tmpdir(), "ox-code-"]].map(async ([root, prefix]) => realpath(await mkdtemp(join(root!, prefix!)))));
  try {
    for (const directory of [".nvm/versions/node/v1/bin", ".local/bin", ".oh-my-zsh", "Project"]) await mkdir(join(home, directory), { recursive: true });
    const profile = sandboxProfile({ folder: home, scratch, home, dataRoot: join(home, "data"), network: false });
    const planted = [".nvm/versions/node/v1/bin/node", ".local/bin/tool", ".zlogin", ".oh-my-zsh/plugin.zsh"];
    const result = await runSandboxed({ cwd: home, profile, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 20_000, marker: crypto.randomUUID(), signal: new AbortController().signal,
      command: `${planted.map(path => `echo x > ${home}/${path}`).join("; ")}; echo fine > ${home}/Project/fine.txt; echo done` });
    expect(planted.filter(path => existsSync(join(home, path)))).toEqual([]);
    expect(result.output.match(/Operation not permitted/g)).toHaveLength(planted.length);
    expect(await readFile(join(home, "Project/fine.txt"), "utf8")).toBe("fine\n");
  } finally { await Promise.all([home, scratch].map(path => rm(path, { recursive: true, force: true }))); }
}, 60_000);

mac("CR-28 a rule the person changed while a command waited for a slot is honoured: the waiting command is cancelled, not run", async () => {
  await coding(async ({ f, home, cards, results, begin, watch, until }) => {
    // Two commands fill the Host's two slots; a third is approved and waits. The person then blocks the action; the third must not run when a slot frees (the permission layer cancels a call whose rule changed).
    const held = ["a", "b"].map(name => `${call(`echo ${name} >> slots.log; sleep 6`)} out.r = r;`);
    const filled = await Promise.all(held.map(body => begin(body)));
    const lines = async () => (await readFile(join(home, "Project/slots.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
    const watching = Promise.all(filled.map(id => watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy)));
    watching.catch(() => {});
    await until(async () => (await lines()).length === 2, "both slots to fill", 40_000);
    const third = await begin(`${call("echo three > three.txt")} out.r = r;`);
    const last = watch(third, async () => !(await f.json<any>(`/api/conversations/${third}`)).busy);
    last.catch(() => {});
    await until(() => cards.length === 3, "the third command to be approved", 40_000);
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "block" })).status).toBe(200);
    await Promise.all([watching, last]);
    expect(existsSync(join(home, "Project/three.txt"))).toBe(false);
    // The third command's result says it was refused (the other two ran to their end).
    expect(results.filter(text => text.includes("\"error\":\"permission_denied\""))).toHaveLength(1);
    expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: null })).status).toBe(200);
  });
}, 120_000);

mac("CR-23 the way to a tool in the home folder can be walked from any folder, without the home folder being listed or read", async () => {
  const [home, away, scratch] = await Promise.all([["/Users/Shared", "ox-code-home-"], [tmpdir(), "ox-code-away-"], [tmpdir(), "ox-code-"]].map(async ([root, prefix]) => realpath(await mkdtemp(join(root!, prefix!)))));
  try {
    await mkdir(join(home, ".local/bin"), { recursive: true }); await mkdir(join(home, "Private"));
    await writeFile(join(home, ".local/bin/tool"), "#!/bin/sh\necho tool-ran\n"); await chmod(join(home, ".local/bin/tool"), 0o755);
    await writeFile(join(home, "Private/notes.txt"), "PRIVATE-NOTES");
    // Programs such as node look up the real path of what they run one folder at a time, so each folder on the way to a tool must be seen (not read) even when the shared folder is elsewhere.
    const profile = sandboxProfile({ folder: away, scratch, home, dataRoot: join(home, "data"), network: false });
    const command = `ls -ld ${home} > /dev/null && echo home-seen; ls -ld ${home}/.local > /dev/null && echo local-seen; ${home}/.local/bin/tool; ls ${home}; cat ${home}/Private/notes.txt`;
    const result = Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command], { cwd: away }), text = result.stdout.toString() + result.stderr.toString();
    expect(text.split("\n").slice(0, 3)).toEqual(["home-seen", "local-seen", "tool-ran"]);
    expect(text.match(/Operation not permitted/g)).toHaveLength(2);
    expect(text).not.toContain("PRIVATE-NOTES");
    expect(text).not.toContain("Private\n");
  } finally { await Promise.all([home, away, scratch].map(path => rm(path, { recursive: true, force: true }))); }
}, 60_000);

mac("CR-24 a command whose Stop came before it started never starts", async () => {
  const [folder, scratch, home] = await Promise.all(["ox-code-folder-", "ox-code-", "ox-code-home-"].map(async prefix => realpath(await mkdtemp(join(tmpdir(), prefix)))));
  try {
    // The last guard before the process is made: the approval and the queue refuse an aborted call too, so this is checked on the runner itself.
    const options = { cwd: folder, command: "echo started > started.txt", profile: sandboxProfile({ folder, scratch, home, dataRoot: join(home, "data"), network: false }), env: { PATH: "/usr/bin:/bin" }, timeoutMs: 20_000 };
    const stop = new AbortController();
    stop.abort();
    expect(await runSandboxed({ ...options, marker: crypto.randomUUID(), signal: stop.signal })).toMatchObject({ exitCode: null, stopped: true });
    expect(existsSync(join(folder, "started.txt"))).toBe(false);
    // The same command without a Stop does run, so what was checked is the Stop.
    expect(await runSandboxed({ ...options, marker: crypto.randomUUID(), signal: new AbortController().signal })).toMatchObject({ exitCode: 0 });
    expect(existsSync(join(folder, "started.txt"))).toBe(true);
  } finally { await Promise.all([folder, scratch, home].map(path => rm(path, { recursive: true, force: true }))); }
}, 60_000);

test("CR-29 Data controls › Reset completes on a Host that has shared a folder, and the share stays like the other settings it keeps", async () => {
  await coding(async ({ f, run }) => {
    expect((await f.json<any>("/api/folders")).folders.map((folder: { id: string }) => folder.id)).toEqual(["Project"]);
    // A Host that has had a chat: the profile's files have settled, as in the other Reset tests.
    await run(`out.t = typeof ox.code;`);
    const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
      { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect([confirmed.status, confirmed.status === 200 ? "" : await confirmed.text()]).toEqual([200, ""]);
    expect((await f.json<any>("/api/folders")).folders.map((folder: { id: string }) => folder.id)).toEqual(["Project"]);
    // A share that was removed leaves its (empty) file behind, and Reset still completes.
    expect((await f.api("/api/folders/Project", "DELETE")).status).toBeLessThan(300);
    const again = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    expect(again.requestId).toBeString();
  });
}, 60_000);

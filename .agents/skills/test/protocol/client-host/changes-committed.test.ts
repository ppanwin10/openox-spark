import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0111 (OPENOX_CHANGES_COMMITTED, needs OPENOX_RUN_CHANGES): the Changes sheet follows the repository the commands ran in and shows what the request committed. Real git, a real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Status = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
type ChangeFile = { path: string; status: Status; added?: number; deleted?: number; binary?: true; from?: string };
type Committed = { commits: { hash: string; subject: string }[]; moreCommits: number; files: ChangeFile[]; more: number; partial?: true; error?: string };
type RepoChanges = { id: string; folder: string; inside?: string; git: boolean; branch?: string | null; files: ChangeFile[]; more: number; committed?: Committed; partial?: true; error?: string };
type Changes = { now: number; folders: RepoChanges[] };
type Diff = { path: string; binary: boolean; cut: boolean; text: string };
/** A command of a request: `cwd` is a folder inside the share (none: the share's root). */
type Step = string | { cwd?: string; command?: string };
type World = { f: Fixture; home: string; project: string;
  /** Real git as the person's own terminal runs it, in a folder of the share ("" is the share's root; the folder is made if it is not there). */
  git(dir: string, ...args: string[]): Promise<string>;
  write(path: string, text: string): Promise<void>;
  /** A repository in a folder of the share with its files and one commit "first". */
  repo(dir: string, files?: Record<string, string>): Promise<void>;
  /** One request, in a new chat or in the chat `chat`: the agent runs the steps in order (a string is the folder; the command is `true` unless one is given). */
  request(steps: Step[], chat?: number): Promise<number>;
  /** The same request, sent and not waited for (the id of its chat). */
  begin(steps: Step[], chat?: number): Promise<number>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void>;
  changes(id: number): Promise<Changes>;
  diff(id: number, query: { folder?: string; inside?: string; scope?: string; path: string }): Promise<Response>;
  /** Commit what is there, as a person would. */
  commit(dir: string, subject: string): Promise<void>;
  head(dir: string): Promise<string>;
  runs(): number };

const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const identity = ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];
const byPath = (files: ChangeFile[]) => Object.fromEntries(files.map(file => [file.path, file]));

async function committing(work: (world: World) => Promise<void>, options: { extra?: Record<string, string> } = {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-committed-home-")));
  const project = join(home, "Project");
  await mkdir(project, { recursive: true });
  const git = async (dir: string, ...args: string[]) => {
    await mkdir(join(project, dir), { recursive: true });
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: join(project, dir), env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  const write = async (path: string, text: string) => { await mkdir(dirname(join(project, path)), { recursive: true }); await writeFile(join(project, path), text); };
  const repo = async (dir: string, files: Record<string, string> = { "readme.txt": "hello\n" }) => {
    await git(dir, "init", "-q");
    for (const [name, text] of Object.entries(files)) await write(join(dir, name), text);
    await git(dir, "add", "--", ...Object.keys(files));
    await git(dir, "commit", "-q", "-m", "first");
  };
  try {
    await fixture(async f => {
      const sources: string[] = [], results: string[] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        return callTool("execute", { purpose: "Run it", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" })).status).toBeLessThan(300);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const begin = async (steps: Step[], chat?: number) => {
        const runs = steps.map(step => typeof step === "string" ? { cwd: step } : step).map(({ cwd, command }) =>
          `out.r.push(await ox.code.run({ purpose: "Step", folder: "Project", command: ${JSON.stringify(command ?? "true")}${cwd ? `, cwd: ${JSON.stringify(cwd)}` : ""} }).then(value => value, error => ({ error: error.code, message: error.message })));`);
        sources.push(`const out = { r: [] }; ${runs.join("\n")}\nreturn "R:" + JSON.stringify(out) + ":R";`);
        const id = chat ?? (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        return id;
      };
      const request = async (steps: Step[], chat?: number) => {
        const before = results.length;
        const id = await begin(steps, chat);
        await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > before, "the commands to finish");
        for (const run of JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!).r) expect(run.exitCode).toBe(0);
        return id;
      };
      const changes = (id: number) => f.json<Changes>(`/api/conversations/${id}/changes`);
      const diff = (id: number, query: { folder?: string; inside?: string; scope?: string; path: string }) => {
        const parameters = new URLSearchParams({ folder: query.folder ?? "Project", path: query.path });
        if (query.inside !== undefined) parameters.set("inside", query.inside);
        if (query.scope !== undefined) parameters.set("scope", query.scope);
        return f.api(`/api/conversations/${id}/changes/diff?${parameters}`);
      };
      const commit = async (dir: string, subject: string) => { await git(dir, "add", "-A"); await git(dir, "commit", "-q", "-m", subject); };
      const head = async (dir: string) => (await git(dir, "rev-parse", "HEAD")).trim();
      await work({ f, home, project, git, write, repo, begin, request, until, changes, diff, commit, head, runs: () => (f.host.folderChanges as unknown as { runs: number }).runs });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1", OPENOX_CHANGES_COMMITTED: "1",
      OPENOX_CHANGES_REUSE_MS: "50", ...options.extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

mac("CH-22 with the gate off a repository in a subfolder is read as 0108 read it (the share's root only, uncommitted only, no new field), and nothing is read before a command; without the sheet there are no routes", async () => {
  await committing(async world => {
    await world.repo("clock");
    const before = world.runs();
    const id = await world.request(["clock"]);
    expect(world.runs()).toBe(before);
    await world.write("clock/new.txt", "new\n");
    await world.commit("clock", "Add new");
    expect((await world.changes(id)).folders).toEqual([{ id: "Project", folder: "Project", git: false, files: [], more: 0 }]);
    // The new parameters are ignored: the share's root is not a repository, so there is no such file.
    expect((await world.diff(id, { inside: "clock", scope: "committed", path: "new.txt" })).status).toBe(404);
  }, { extra: { OPENOX_CHANGES_COMMITTED: "0" } });
  await committing(async world => {
    const id = await world.request([""]);
    expect((await world.f.api(`/api/conversations/${id}/changes`)).status).toBe(404);
  }, { extra: { OPENOX_RUN_CHANGES: "0" } });
}, 240_000);

mac("CH-23 the repository is the one the commands ran in: a subfolder's, from its own folder or one inside it; the root's, and both in the order they ran; and none", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.txt": "a\n", "src/b.txt": "b\n" });
    await world.write("clock/new.txt", "new\n");
    // From the repository's own folder and from a folder inside it: the one repository, named by the share and the path inside it, with paths relative to it.
    for (const cwd of ["clock", "clock/src"]) {
      const id = await world.request([cwd]);
      expect((await world.changes(id)).folders).toMatchObject([{ id: "Project", folder: "Project", inside: "clock", git: true, branch: "main", files: [{ path: "new.txt", status: "untracked" }], more: 0 }]);
    }
    // Twice in one request is one entry.
    expect((await world.changes(await world.request(["clock", "clock/src", "clock"]))).folders).toHaveLength(1);
    // The root a repository too: an entry for each repository the commands ran in, in the order they first ran.
    await world.repo("", { "root.txt": "root\n" });
    expect((await world.changes(await world.request(["", "clock"]))).folders.map(folder => [folder.inside, folder.git])).toEqual([[undefined, true], ["clock", true]]);
    expect((await world.changes(await world.request(["clock", ""]))).folders.map(folder => [folder.inside, folder.git])).toEqual([["clock", true], [undefined, true]]);
    // Only where they ran: the root's repository is not listed for a request that ran in the subfolder alone.
    expect((await world.changes(await world.request(["clock"]))).folders.map(folder => folder.inside)).toEqual(["clock"]);
  });
  // No repository on the way up to the share's root: the share's root, as 0108 says, "not a repository".
  await committing(async world => {
    await world.write("docs/readme.txt", "docs\n");
    expect((await world.changes(await world.request(["docs"]))).folders).toEqual([{ id: "Project", folder: "Project", git: false, files: [], more: 0 }]);
  });
}, 240_000);

mac("CH-24 what the request committed: the branch, the commits since it began (newest first), the files that differ from where it began, and a file edited after its commit in both groups", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.js": "1\n2\n3\n", "gone.js": "g\n", "move.js": "m1\nm2\nm3\nm4\n" });
    const id = await world.request(["clock"]);
    // The agent's work after the request's first command began: a branch of its own, two commits (the second removes and renames files), then one more edit that is not committed.
    await world.git("clock", "checkout", "-q", "-b", "ox/clock");
    await world.write("clock/a.js", "1\n2\n3\n4\n");
    await world.commit("clock", "Add a line");
    await world.write("clock/b.js", "b1\nb2\n");
    await world.git("clock", "rm", "-q", "gone.js");
    await world.git("clock", "mv", "move.js", "moved.js");
    await world.write("clock/moved.js", "m1\nm2\nm3\nm4x\n");
    await world.commit("clock", "Add b");
    await world.write("clock/a.js", "1\n2\n3\n4\n5\n");
    const [one] = (await world.changes(id)).folders;
    expect(one).toMatchObject({ id: "Project", folder: "Project", inside: "clock", git: true, branch: "ox/clock" });
    const log = (await world.git("clock", "log", "--format=%h %s", "-2")).trim().split("\n").map(line => ({ hash: line.split(" ")[0]!, subject: line.slice(line.indexOf(" ") + 1) }));
    expect(log.map(commit => commit.subject)).toEqual(["Add b", "Add a line"]);
    expect(one!.committed).toMatchObject({ commits: log, moreCommits: 0, more: 0 });
    // The net change from where the request began, with git's own counts: a.js had three lines and has four in the commits; b.js is new; gone.js is gone; move.js is moved.js with one line changed.
    expect(byPath(one!.committed!.files)).toEqual({ "a.js": { path: "a.js", status: "modified", added: 1, deleted: 0 }, "b.js": { path: "b.js", status: "added", added: 2, deleted: 0 },
      "gone.js": { path: "gone.js", status: "deleted", added: 0, deleted: 1 }, "moved.js": { path: "moved.js", status: "renamed", from: "move.js", added: 1, deleted: 1 } });
    // The renamed file's diff says so.
    const moved = await (await world.diff(id, { inside: "clock", scope: "committed", path: "moved.js" })).json() as Diff;
    expect(moved.text).toContain("rename from move.js");
    expect(moved.text).toContain("-m4\n+m4x");
    // What is not committed is 0108's list, against HEAD: the fifth line only.
    expect(one!.files).toEqual([{ path: "a.js", status: "modified", added: 1, deleted: 0 }]);
  });
  // A command that commits: the baseline was read before it ran, so its own commit counts.
  await committing(async world => {
    await world.repo("clock");
    // Two commands of one request, each committing: the baseline was read before the first and stays, so both commits count (it is not read again before the second).
    const id = await world.request([{ cwd: "clock", command: "echo hi > a.txt && git add -A && git commit -qm 'The agent commits' && git branch --show-current" },
      { cwd: "clock", command: "echo ho > b.txt && git add -A && git commit -qm 'The agent commits again'" }]);
    const [one] = (await world.changes(id)).folders;
    expect(one!.committed!.commits.map(commit => commit.subject)).toEqual(["The agent commits again", "The agent commits"]);
    expect(one!.committed!.files).toEqual([{ path: "a.txt", status: "added", added: 1, deleted: 0 }, { path: "b.txt", status: "added", added: 1, deleted: 0 }]);
    expect(one!.files).toEqual([]);
  });
}, 240_000);

mac("CH-25 a file's diff is the one of its group: the baseline against HEAD for a committed file, 0108's for an uncommitted one; the rest is not found", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.js": "1\n2\n3\n" });
    const id = await world.request(["clock"]);
    await world.write("clock/a.js", "1\n2\n3\n4\n");
    await world.write("clock/b.js", "b\n");
    await world.commit("clock", "Add 4 and b");
    await world.write("clock/a.js", "1\n2\n3\n4\n5\n");
    const read = async (query: { inside?: string; scope?: string; path: string }) => (await (await world.diff(id, query)).json()) as Diff;
    const committed = await read({ inside: "clock", scope: "committed", path: "a.js" });
    expect(committed.text).toContain("\n+4\n");
    expect(committed.text).not.toContain("+5");
    const uncommitted = await read({ inside: "clock", scope: "uncommitted", path: "a.js" });
    expect(uncommitted.text).toContain("\n+5\n");
    expect(uncommitted.text).not.toContain("+4");
    // The scope is uncommitted when it is not said.
    expect((await read({ inside: "clock", path: "a.js" })).text).toBe(uncommitted.text);
    expect((await read({ inside: "clock", scope: "committed", path: "b.js" })).text).toContain("+b");
    // A file only the other group has, a path git did not list, an unknown scope, a repository the commands did not run in, and paths that are not names.
    for (const query of [{ scope: "uncommitted", path: "b.js" }, { scope: "committed", path: "nothing.js" }, { scope: "everything", path: "a.js" }, { inside: "other", scope: "committed", path: "a.js" },
      { inside: "../clock", scope: "committed", path: "a.js" }, { inside: "clock", scope: "committed", path: "../a.js" }, { inside: "clock", scope: "committed", path: "/etc/hosts" }, { inside: "clock", scope: "committed", path: "a.js\0" }]) {
      expect([query, (await world.diff(id, { inside: "clock", ...query })).status]).toEqual([query, 404]);
    }
  });
}, 240_000);

mac("CH-26 a repository with no commit when the request began has the empty tree as its baseline: every commit is listed and every file is added", async () => {
  await committing(async world => {
    await world.git("clock", "init", "-q");
    const id = await world.request(["clock"]);
    expect((await world.changes(id)).folders[0]!.committed).toBeUndefined();
    await world.write("clock/a.js", "x\n");
    await world.commit("clock", "First");
    await world.write("clock/b.js", "y\n");
    await world.commit("clock", "Second");
    await Bun.sleep(150);
    const [one] = (await world.changes(id)).folders;
    expect(one!.committed!.commits.map(commit => commit.subject)).toEqual(["Second", "First"]);
    expect(one!.committed!.files).toEqual([{ path: "a.js", status: "added", added: 1, deleted: 0 }, { path: "b.js", status: "added", added: 1, deleted: 0 }]);
    expect(await (await world.diff(id, { inside: "clock", scope: "committed", path: "a.js" })).json()).toMatchObject({ binary: false, text: expect.stringContaining("+x") });
  });
}, 240_000);

mac("CH-27 history the request rewrote: an amend shows the commit as it is now; a reset to before where the request began shows no commits and the files that differ now", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.js": "1\n" });
    await world.write("clock/b.js", "b\n");
    await world.commit("clock", "Second");
    const base = await world.head("clock");
    const id = await world.request(["clock"]);
    await world.write("clock/c.js", "c\n");
    await world.commit("clock", "Add c");
    await world.git("clock", "commit", "-q", "--amend", "-m", "Add c, said better");
    await Bun.sleep(150);
    let [one] = (await world.changes(id)).folders;
    expect(one!.committed!.commits.map(commit => commit.subject)).toEqual(["Add c, said better"]);
    expect(one!.committed!.files).toEqual([{ path: "c.js", status: "added", added: 1, deleted: 0 }]);
    // HEAD behind where the request began: nothing was committed since, and what differs now is b.js gone.
    await world.git("clock", "reset", "-q", "--hard", `${base}~1`);
    await Bun.sleep(150);
    [one] = (await world.changes(id)).folders;
    expect(one!.committed).toMatchObject({ commits: [], moreCommits: 0, files: [{ path: "b.js", status: "deleted" }] });
  });
}, 240_000);

mac("CH-28 a repository is read only if every folder on the way is a real folder holding a real .git directory: a .git file, a .git link, a folder swapped for a link after the command ran", async () => {
  await committing(async world => {
    // A worktree or a submodule has `.git` as a file; a link to a git directory is not the folder's own: neither is read, and git is not even started for it.
    await world.write("wt/.git", "gitdir: /nonexistent\n");
    await world.write("wt/a.txt", "x\n");
    let mark = world.runs();
    expect((await world.changes(await world.request(["wt"]))).folders).toEqual([{ id: "Project", folder: "Project", inside: "wt", git: false, files: [], more: 0 }]);
    expect(world.runs()).toBe(mark);
    await world.repo("real", { "a.txt": "real\n" });
    await mkdir(join(world.project, "ln"));
    await symlink(join(world.project, "real/.git"), join(world.project, "ln/.git"));
    mark = world.runs();
    expect((await world.changes(await world.request(["ln"]))).folders).toEqual([{ id: "Project", folder: "Project", inside: "ln", git: false, files: [], more: 0 }]);
    expect(world.runs()).toBe(mark);
    // A folder the command ran in, swapped for a link to a repository outside the share while the sheet is open: nothing of that repository is read, and git is not started for it.
    await world.repo("clock", { "a.txt": "a\n" });
    const id = await world.request(["clock"]);
    const outside = join(world.home, "outside");
    await mkdir(outside);
    await Bun.spawn(["git", ...identity, "init", "-q"], { cwd: outside, env: { ...process.env, ...gitEnv } }).exited;
    await writeFile(join(outside, "secret.txt"), "the secret\n");
    await rename(join(world.project, "clock"), join(world.project, "clock-moved"));
    await symlink(outside, join(world.project, "clock"));
    mark = world.runs();
    const answer = JSON.stringify(await world.changes(id));
    expect(answer).not.toContain("secret");
    expect((await world.changes(id)).folders).toEqual([{ id: "Project", folder: "Project", inside: "clock", git: false, files: [], more: 0 }]);
    expect(world.runs()).toBe(mark);
    expect((await world.diff(id, { inside: "clock", scope: "uncommitted", path: "secret.txt" })).status).toBe(404);
  });
}, 240_000);

mac("CH-29 20 commits at most, 300 files at most, and a subject is a line of text: control and direction characters shown as codes, cut at 200 characters", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.txt": "a\n" });
    const id = await world.request(["clock"]);
    for (let index = 1; index <= 25; index++) await world.git("clock", "commit", "-q", "--allow-empty", "-m", `Commit ${index}`);
    for (let index = 0; index < 400; index++) await world.write(`clock/many/f${String(index).padStart(3, "0")}.txt`, "x\n");
    await world.commit("clock", "Many files");
    await world.git("clock", "commit", "-q", "--allow-empty", "-m", "bell\u0007 and \u202Eflip\nsecond line of the same paragraph\n\nthe body, which is not the subject");
    await world.git("clock", "commit", "-q", "--allow-empty", "-m", "y".repeat(500));
    const [one] = (await world.changes(id)).folders;
    const committed = one!.committed!;
    expect(committed.commits).toHaveLength(20);
    expect(committed.moreCommits).toBe(8);
    expect(committed.commits[0]!.subject).toBe(`${"y".repeat(200)}…`);
    const subject = committed.commits[1]!.subject;
    expect(subject).not.toContain("\u0007");
    expect(subject).not.toContain("\u202E");
    expect(subject).toContain("<U+202E>");
    expect(subject).not.toContain("\n");
    expect(subject).not.toContain("the body");
    expect(committed.commits[2]!.subject).toBe("Many files");
    expect(committed.files).toHaveLength(300);
    expect(committed.more).toBe(100);
  });
}, 240_000);

mac("CH-29b a file named HEAD, or like the baseline's hash or the empty tree's, does not make the committed group fail", async () => {
  await committing(async world => {
    await world.repo("clock", { "a.txt": "a\n" });
    const base = await world.head("clock");
    const id = await world.request(["clock"]);
    await world.write("clock/HEAD", "not a revision\n");
    await world.write(`clock/${base}`, "named like the baseline\n");
    await world.commit("clock", "Odd names");
    const [one] = (await world.changes(id)).folders;
    expect(one!.committed!.error).toBeUndefined();
    expect(one!.committed!.commits.map(commit => commit.subject)).toEqual(["Odd names"]);
    expect(one!.committed!.files.map(file => file.path).sort()).toEqual(["HEAD", base].sort());
    expect(await (await world.diff(id, { inside: "clock", scope: "committed", path: "HEAD" })).json()).toMatchObject({ text: expect.stringContaining("+not a revision") });
  });
  // The same where the repository had no commit when the request began: the empty tree is the baseline.
  await committing(async world => {
    await world.git("clock", "init", "-q");
    const id = await world.request(["clock"]);
    await world.write("clock/HEAD", "not a revision\n");
    await world.write("clock/4b825dc642cb6eb9a060e54bf8d69288fbee4904", "named like the empty tree\n");
    await world.commit("clock", "Odd names");
    const [one] = (await world.changes(id)).folders;
    expect(one!.committed!.error).toBeUndefined();
    expect(one!.committed!.files.map(file => file.path).sort()).toEqual(["4b825dc642cb6eb9a060e54bf8d69288fbee4904", "HEAD"]);
  });
}, 240_000);

mac("CH-30 the next request reads where the repository stands again: its committed group starts afresh, and a repository it did not run in is not listed", async () => {
  await committing(async world => {
    await world.repo("clock");
    const id = await world.request(["clock"]);
    await world.write("clock/a.txt", "a\n");
    await world.commit("clock", "First request's work");
    expect((await world.changes(id)).folders[0]!.committed!.commits.map(commit => commit.subject)).toEqual(["First request's work"]);
    await world.request(["clock"], id);
    expect((await world.changes(id)).folders[0]!.committed).toBeUndefined();
    await world.write("clock/b.txt", "b\n");
    await world.commit("clock", "Second request's work");
    await Bun.sleep(150);
    expect((await world.changes(id)).folders[0]!.committed!.commits.map(commit => commit.subject)).toEqual(["Second request's work"]);
    await world.request([""], id);
    expect((await world.changes(id)).folders.map(folder => folder.inside)).toEqual([undefined]);
  });
}, 240_000);

mac("CH-30b a baseline that could not be read is not read again for the request: one attempt for two commands, and no committed group (the failure is never taken for a hash)", async () => {
  // A git that cannot say where HEAD is while a marker file is in the repository's folder (outside the temporary folders, which the sandbox hides, so that the stand-in can be run at all).
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-committed-git-")));
  const fake = join(stand, "git");
  await writeFile(fake, "#!/bin/sh\ncase \"$*\" in\n  *\"rev-parse --verify --quiet HEAD\"*) [ -e .fail-head ] && exit 128;;\nesac\nexec git \"$@\"\n");
  await chmod(fake, 0o755);
  try {
    await committing(async world => {
      await world.repo("clock");
      await world.write("clock/.fail-head", "x\n");
      const before = world.runs();
      const id = await world.request(["clock", "clock"]);
      expect(world.runs() - before).toBe(1);
      await rm(join(world.project, "clock/.fail-head"));
      await world.write("clock/a.txt", "a\n");
      await world.commit("clock", "After the failed read");
      await Bun.sleep(150);
      const [one] = (await world.changes(id)).folders;
      expect(one).toMatchObject({ inside: "clock", git: true, branch: "main" });
      expect(one!.committed).toBeUndefined();
      expect((await world.diff(id, { inside: "clock", scope: "committed", path: "a.txt" })).status).toBe(404);
    }, { extra: { OX_TEST_GIT: fake } });
  } finally { await rm(stand, { recursive: true, force: true }); }
}, 240_000);

mac("CH-30c Stop while the baseline is being read ends the read's git at once, not at the read's own bound, and the command does not start", async () => {
  // A git that does not answer where HEAD is, for as long as a marker file is in the repository's folder: it waits 29.7 s (the read's bound is 3 s), by a time no other process has.
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-committed-git-")));
  const fake = join(stand, "git");
  await writeFile(fake, "#!/bin/sh\ncase \"$*\" in\n  *\"rev-parse --verify --quiet HEAD\"*) [ -e .hang-head ] && exec sleep 29.7;;\nesac\nexec git \"$@\"\n");
  await chmod(fake, 0o755);
  const waiting = () => Bun.spawnSync(["pgrep", "-f", "(^|/)sleep 29\\.7$"]).exitCode === 0;
  try {
    await committing(async world => {
      await world.repo("clock");
      await world.write("clock/.hang-head", "x\n");
      const id = await world.begin([{ cwd: "clock", command: "touch ran.txt" }]);
      await world.until(waiting, "the baseline read's git to be waiting");
      const stopped = Date.now();
      await world.f.json(`/api/conversations/${id}/stop`, "POST", {});
      await world.until(() => !waiting(), "the read's git to end", 20_000);
      expect(Date.now() - stopped).toBeLessThan(1_500);
      await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy, "the chat to be free", 20_000);
      await Bun.sleep(300);
      expect(existsSync(join(world.project, "clock/ran.txt"))).toBe(false);
    }, { extra: { OX_TEST_GIT: fake } });
  } finally { await rm(stand, { recursive: true, force: true }); }
}, 240_000);

mac("CH-31 the committed group's git processes run once for each HEAD, not for each read", async () => {
  await committing(async world => {
    await world.repo("clock");
    const id = await world.request(["clock"]);
    await world.write("clock/a.txt", "a\n");
    await world.commit("clock", "Add a");
    const cost = async () => { await Bun.sleep(150); const mark = world.runs(); await world.changes(id); return world.runs() - mark; };
    const cold = await cost();
    const warm = await cost();
    // The log, the count and the two tree diffs are not run again while HEAD is where it was.
    expect(cold - warm).toBeGreaterThanOrEqual(4);
    expect(await cost()).toBe(warm);
    await world.write("clock/b.txt", "b\n");
    await world.commit("clock", "Add b");
    expect(await cost()).toBe(cold);
  });
}, 240_000);

mac("CH-33 the share's root, when it is not a repository, is left out while a repository is shown (a model's first `git status` at the root must not head the sheet); alone it stays, and so do two entries that are both no repository; a folder inside the share whose .git is a file stays beside a repository, and so does a root that is a repository and could not be read", async () => {
  // Decision 0112 §2.
  await committing(async world => {
    await world.repo("clock");
    const id = await world.request(["", "clock"]);
    const { folders } = await world.changes(id);
    expect(folders.map(folder => [folder.inside ?? "", folder.git])).toEqual([["clock", true]]);
  });
  await committing(async world => {
    const id = await world.request([""]);
    expect((await world.changes(id)).folders).toEqual([{ id: "Project", folder: "Project", git: false, files: [], more: 0 }]);
  });
  await committing(async world => {
    await world.write("odd/.git", "gitdir: /elsewhere\n");
    const id = await world.request(["", "odd"]);
    const { folders } = await world.changes(id);
    expect(folders.map(folder => [folder.inside ?? "", folder.git])).toEqual([["", false], ["odd", false]]);
  });
  // A folder inside the share that is said to be no repository (its .git is a file) stays beside a real repository; only the root's bare entry goes.
  await committing(async world => {
    await world.repo("clock");
    await world.write("odd/.git", "gitdir: /elsewhere\n");
    const id = await world.request(["", "clock", "odd"]);
    const { folders } = await world.changes(id);
    expect(folders.map(folder => [folder.inside ?? "", folder.git])).toEqual([["clock", true], ["odd", false]]);
  });
  // A root that is itself a repository and could not be read (git did not answer in time, by a marker file in it) is not left out beside the project inside it: the sheet draws it with its Try again.
  // (A root with no .git is never read with git, so only a repository's root can be in this state.)
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-committed-git-")));
  const fake = join(stand, "git");
  await writeFile(fake, "#!/bin/sh\ncase \"$*\" in\n  *\"rev-parse --is-inside-work-tree\"*) [ -e .hang-root ] && exec sleep 29.7;;\nesac\nexec git \"$@\"\n");
  await chmod(fake, 0o755);
  try {
    await committing(async world => {
      await world.repo("");
      await world.repo("clock");
      await world.write(".hang-root", "x\n");
      const id = await world.request(["", "clock"]);
      const { folders } = await world.changes(id);
      expect(folders.map(folder => [folder.inside ?? "", folder.git, folder.error ?? null])).toEqual([["", false, "timedOut"], ["clock", true, null]]);
    }, { extra: { OX_TEST_GIT: fake, OPENOX_CHANGES_MAX_MS: "1500" } });
  } finally { await rm(stand, { recursive: true, force: true }); }
}, 240_000);

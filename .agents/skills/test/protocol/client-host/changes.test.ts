import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";
import { relayDecision } from "../../../../../apps/linux/src/remote-access/relay-list";

/** Decision 0108 (OPENOX_RUN_CHANGES, needs OPENOX_RUN_CARD): what the agent changed in a shared git folder, read by the Host with git in the runner's sandbox without any write. Real git, a real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Status = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
type ChangeFile = { path: string; status: Status; added?: number; deleted?: number; binary?: true; from?: string };
type FolderChanges = { id: string; folder: string; git: boolean; files: ChangeFile[]; more: number; partial?: true; error?: string };
type Changes = { now: number; folders: FolderChanges[] };
type Diff = { path: string; binary: boolean; cut: boolean; text: string };
type Repo = "history" | "clean" | "unborn" | "none";
type World = { f: Fixture; home: string; project: string;
  /** Real git in the shared folder, as the person's own terminal runs it (no configuration of theirs). */
  git(...args: string[]): Promise<string>;
  write(path: string, text: string | Buffer): Promise<void>;
  /** A chat whose agent ran one command in the share (inside `cwd` if given): the card has a folder. */
  chat(cwd?: string): Promise<number>;
  changes(id: number): Promise<Changes>;
  diff(id: number, folder: string, path: string): Promise<Response>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const identity = ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];

async function changing(work: (world: World) => Promise<void>, options: { repo?: Repo; share?: string; extra?: Record<string, string> } = {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-home-")));
  const project = join(home, "Project");
  const share = options.share ?? "Project";
  await mkdir(join(project, "src"), { recursive: true });
  const git = async (...args: string[]) => {
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: project, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0 && !args.includes("merge")) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  const write = async (path: string, text: string | Buffer) => { await mkdir(join(project, path, ".."), { recursive: true }); await writeFile(join(project, path), text); };
  const repo = options.repo ?? "history";
  const lines = (name: string, count = 6) => Array.from({ length: count }, (_, index) => `${name} line ${index + 1}`).join("\n") + "\n";
  if (repo !== "none") await git("init", "-q");
  if (repo === "history" || repo === "clean") {
    for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "readme.txt"]) await write(name, lines(name));
    await write("src/main.js", "console.log(\"main\");\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "first");
  } else {
    // No repository, or one with no commit yet: the same two files, not added.
    await write("readme.txt", lines("readme"));
    await write("src/main.js", "console.log(\"main\");\n");
  }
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
      expect((await f.api("/api/folders", "POST", { path: share === "Project" ? "~/Project" : `~/Project/${share}`, access: "readWrite" })).status).toBe(201);
      expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" })).status).toBeLessThan(300);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const chat = async (cwd?: string) => {
        const before = results.length;
        sources.push(`const out = {}; out.r = await ox.code.run({ purpose: "Step", folder: ${JSON.stringify(share)}, command: "true"${cwd ? `, cwd: ${JSON.stringify(cwd)}` : ""} }).then(value => value, error => ({ error: error.code, message: error.message }));\nreturn "R:" + JSON.stringify(out) + ":R";`);
        const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > before, "the command to finish");
        expect(JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!).r.exitCode).toBe(0);
        return id;
      };
      const changes = (id: number) => f.json<Changes>(`/api/conversations/${id}/changes`);
      const diff = (id: number, folder: string, path: string) => f.api(`/api/conversations/${id}/changes/diff?folder=${encodeURIComponent(folder)}&path=${encodeURIComponent(path)}`);
      await work({ f, home, project, git, write, chat, changes, diff, until });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1", ...options.extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

const byPath = (files: ChangeFile[]) => Object.fromEntries(files.map(file => [file.path, file]));
/** What git itself counts for the tracked files, as the person's own terminal would. */
const counts = async (world: World) => Object.fromEntries((await world.git("diff", "--numstat", "-M", "HEAD")).split("\n").filter(Boolean).map(line => { const [added, deleted, path] = line.split("\t"); return [path!, { added: Number(added), deleted: Number(deleted) }]; }));
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** Every file under a folder with its size, time and hash: a snapshot to compare, so that nothing was made, changed or touched. */
async function snapshot(root: string, base = root): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) found.push(...await snapshot(path, base));
    else { const info = await stat(path); found.push(`${path.slice(base.length)} ${info.size} ${info.mtimeMs} ${sha(await readFile(path))}`); }
  }
  return found.sort();
}

mac("CH-01 with the gate off, or on without the Run card, both routes are 404 and the feature is not offered; on, they answer", async () => {
  for (const env of [{ OPENOX_RUN_CHANGES: "0" }, { OPENOX_RUN_CARD: "0" }] as Record<string, string>[]) {
    await changing(async world => {
      const id = await world.chat();
      expect((await world.f.api(`/api/conversations/${id}/changes`)).status).toBe(404);
      expect((await world.diff(id, "Project", "a.txt")).status).toBe(404);
      expect((await world.f.json<any>("/api/settings")).features).not.toHaveProperty("runChanges");
    }, { extra: env });
  }
  await changing(async world => {
    const id = await world.chat();
    expect((await world.f.json<any>("/api/settings")).features.runChanges).toBe(true);
    expect(await world.changes(id)).toMatchObject({ folders: [{ id: "Project", folder: "Project", git: true, files: [], more: 0 }] });
    // A chat with no command has nothing to read; a chat that does not exist is not found.
    const quiet = (await world.f.json<any>("/api/conversations", "POST", {})).id as number;
    expect(await world.changes(quiet)).toMatchObject({ folders: [] });
    expect((await world.f.api("/api/conversations/987654/changes")).status).toBe(404);
  });
}, 240_000);

mac("CH-02 one of each kind of change: the word, the counts git gives, the path relative to the share and the old path of a rename", async () => {
  await changing(async world => {
    const { git, write, project } = world;
    await write("a.txt", `${await readFile(join(project, "a.txt"), "utf8")}added later\n`);
    await write("b.txt", "b.txt line 1\nB CHANGED\nb.txt line 3\nb.txt line 4\nb.txt line 5\nb.txt line 6\n");
    await git("add", "b.txt");
    await rm(join(project, "c.txt"));
    await git("mv", "d.txt", "d2.txt");
    await write("e.txt", "e.txt line 1\ne.txt line 2\nE STAGED\ne.txt line 4\ne.txt line 5\ne.txt line 6\n");
    await git("add", "e.txt");
    await write("e.txt", "e.txt line 1\ne.txt line 2\nE STAGED\ne.txt line 4\ne.txt line 5\nE AGAIN\n");
    await write("f.txt", "new and untracked\n");
    await write("g.txt", "new and staged\n");
    await git("add", "g.txt");
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).toMatchObject({ id: "Project", folder: "Project", git: true, more: 0 });
    const files = byPath(folder!.files), expected: Record<string, { added: number; deleted: number }> = { ...await counts(world), "d2.txt": { added: 0, deleted: 0 } };
    expect(Object.keys(files).sort()).toEqual(["a.txt", "b.txt", "c.txt", "d2.txt", "e.txt", "f.txt", "g.txt"]);
    expect(Object.fromEntries(Object.entries(files).map(([path, file]) => [path, file.status]))).toEqual(
      { "a.txt": "modified", "b.txt": "modified", "c.txt": "deleted", "d2.txt": "renamed", "e.txt": "modified", "f.txt": "untracked", "g.txt": "added" });
    expect(files["d2.txt"]!.from).toBe("d.txt");
    for (const path of ["a.txt", "b.txt", "c.txt", "d2.txt", "e.txt", "g.txt"]) expect({ path, added: files[path]!.added, deleted: files[path]!.deleted }).toEqual({ path, ...expected[path]! });
    // Untracked files have no counts: git does not diff them.
    expect(files["f.txt"]).not.toHaveProperty("added");
  });
}, 240_000);

mac("CH-02b a merge that stopped on a conflict reads conflict", async () => {
  await changing(async world => {
    const { git, write } = world;
    await git("checkout", "-q", "-b", "side");
    await write("a.txt", "side wrote this\n");
    await git("commit", "-q", "-am", "side");
    await git("checkout", "-q", "main");
    await write("a.txt", "main wrote this\n");
    await git("commit", "-q", "-am", "main");
    await git("merge", "side");
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(byPath(folder!.files)["a.txt"]!.status).toBe("conflict");
    expect(folder!.files).toHaveLength(1);
  });
}, 240_000);

mac("CH-02c a new file staged beside the same file gone from the folder is an add and a delete with their own counts, not a rename; a file added with intent-to-add is an add", async () => {
  await changing(async world => {
    const { git, write, project } = world;
    // What `git mv` does, by hand: the new name is staged and the old one is gone from the folder only, so that git, asked to look for renames against the last commit, would pair them.
    await write("moved.txt", await readFile(join(project, "a.txt"), "utf8"));
    await git("add", "moved.txt");
    await rm(join(project, "a.txt"));
    await write("intent.txt", "one\ntwo\nthree\n");
    await git("add", "-N", "intent.txt");
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    const files = byPath(folder!.files);
    expect(files["moved.txt"]).toMatchObject({ status: "added", added: 6, deleted: 0 });
    expect(files["moved.txt"]).not.toHaveProperty("from");
    expect(files["a.txt"]).toMatchObject({ status: "deleted", added: 0, deleted: 6 });
    expect(files["intent.txt"]).toMatchObject({ status: "added", added: 3, deleted: 0 });
  });
}, 240_000);

mac("CH-03 a binary file has no counts and its diff has no text, tracked or not", async () => {
  await changing(async world => {
    const { git, write } = world;
    await write("image.bin", Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 9, 9, 9, 0]));
    await git("add", "image.bin");
    await git("commit", "-q", "-m", "binary");
    await write("image.bin", Buffer.from([0, 1, 2, 4, 0, 255, 253, 0, 9, 8, 9, 0, 7]));
    await write("fresh.bin", Buffer.from([0, 0, 0, 1, 2, 3]));
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    const files = byPath(folder!.files);
    expect(files["image.bin"]).toMatchObject({ status: "modified", binary: true });
    expect(files["image.bin"]).not.toHaveProperty("added");
    for (const path of ["image.bin", "fresh.bin"]) {
      const diff = await (await world.diff(id, "Project", path)).json() as Diff;
      expect(diff).toMatchObject({ path, binary: true, text: "", cut: false });
    }
  });
}, 240_000);

mac("CH-04 a folder that is no repository, a repository with no change, and one with no commit yet", async () => {
  await changing(async world => {
    const id = await world.chat();
    expect(await world.changes(id)).toMatchObject({ folders: [{ git: false, files: [], more: 0 }] });
    expect((await world.diff(id, "Project", "readme.txt")).status).toBe(404);
  }, { repo: "none" });
  await changing(async world => {
    expect(await world.changes(await world.chat())).toMatchObject({ folders: [{ git: true, files: [], more: 0 }] });
  }, { repo: "clean" });
  await changing(async world => {
    await world.git("add", "readme.txt");
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).toMatchObject({ git: true });
    const files = byPath(folder!.files);
    expect(files["readme.txt"]).toMatchObject({ status: "added" });
    expect(files["src/main.js"]).toMatchObject({ status: "untracked" });
    for (const file of folder!.files) expect(file).not.toHaveProperty("added");
    const diff = await (await world.diff(id, "Project", "readme.txt")).json() as Diff;
    expect(diff.text).toContain("+readme line 1");
  }, { repo: "unborn" });
}, 240_000);

mac("CH-04b a repository inside the folder is one entry that ends with a slash, and there is no text to show for it", async () => {
  await changing(async world => {
    const { write, project } = world;
    await write("vendor/lib/code.txt", "inside\n");
    const spawned = Bun.spawn(["git", ...identity, "init", "-q"], { cwd: join(project, "vendor/lib"), env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    expect(await spawned.exited).toBe(0);
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder!.files).toEqual([{ path: "vendor/lib/", status: "untracked" }]);
    const diff = await world.diff(id, "Project", "vendor/lib/");
    expect(diff.status).toBe(200);
    expect(await diff.json()).toEqual({ path: "vendor/lib/", binary: false, cut: false, text: "" });
  });
}, 240_000);

mac("CH-05 a command that ran in a folder inside the share reads the whole repository, relative to the share", async () => {
  await changing(async world => {
    await world.write("src/main.js", "console.log(\"changed\");\n");
    await world.write("readme.txt", "changed readme\n");
    const [folder] = (await world.changes(await world.chat("src"))).folders;
    expect(folder!.files.map(file => file.path).sort()).toEqual(["readme.txt", "src/main.js"]);
  });
}, 240_000);

mac("CH-06 a share that is a folder inside a repository is no repository to the sandbox", async () => {
  await changing(async world => {
    await world.write("src/main.js", "console.log(\"changed\");\n");
    const id = await world.chat();
    expect(await world.changes(id)).toMatchObject({ folders: [{ id: "src", folder: "src", git: false, files: [] }] });
  }, { share: "src" });
}, 240_000);

mac("CH-07 more files than the bound: the bound are listed and the rest are counted", async () => {
  await changing(async world => {
    for (let index = 1; index <= 12; index++) await world.write(`new/file-${String(index).padStart(2, "0")}.txt`, `file ${index}\n`);
    const [folder] = (await world.changes(await world.chat())).folders;
    expect(folder!.files).toHaveLength(5);
    expect(folder!.more).toBe(7);
  }, { extra: { OPENOX_CHANGES_MAX_FILES: "5" } });
}, 240_000);

mac("CH-07b a listing too long to read whole says it is partial, and never shows half a name", async () => {
  await changing(async world => {
    const names = Array.from({ length: 15 }, (_, index) => `new/a-rather-long-file-name-number-${String(index).padStart(2, "0")}.txt`);
    for (const name of names) await world.write(name, "x\n");
    const [folder] = (await world.changes(await world.chat())).folders;
    expect(folder).toMatchObject({ git: true, partial: true });
    expect(folder!.files.length).toBeGreaterThan(0);
    expect(folder!.files.length).toBeLessThan(names.length);
    for (const file of folder!.files) expect(names).toContain(file.path);
  }, { extra: { OPENOX_CHANGES_MAX_LISTING: "300" } });
}, 240_000);

mac("CH-08 a modified file's diff is what git prints for it, with its headers and three lines of context", async () => {
  await changing(async world => {
    const { git, write, project } = world;
    const text = (await readFile(join(project, "a.txt"), "utf8")).split("\n");
    text[1] = "SECOND CHANGED"; text.splice(4, 0, "INSERTED");
    await write("a.txt", text.join("\n"));
    const id = await world.chat();
    const diff = await (await world.diff(id, "Project", "a.txt")).json() as Diff;
    const expected = await git("-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "HEAD", "--", "a.txt");
    expect(diff).toMatchObject({ path: "a.txt", binary: false, cut: false });
    expect(diff.text).toBe(expected);
    expect(diff.text).toContain("+SECOND CHANGED");
  });
}, 240_000);

mac("CH-09 an untracked file shows as all added under a new file header, and a deleted one as all removed", async () => {
  await changing(async world => {
    await world.write("fresh.txt", "one\ntwo\nthree\n");
    await rm(join(world.project, "c.txt"));
    const id = await world.chat();
    const fresh = await (await world.diff(id, "Project", "fresh.txt")).json() as Diff;
    expect(fresh.text).toContain("new file mode");
    expect(fresh.text.split("\n").filter(line => line.startsWith("+") && !line.startsWith("+++"))).toEqual(["+one", "+two", "+three"]);
    expect(fresh.text.split("\n").some(line => line.startsWith("-") && !line.startsWith("---"))).toBe(false);
    const gone = await (await world.diff(id, "Project", "c.txt")).json() as Diff;
    expect(gone.text).toContain("deleted file mode");
    expect(gone.text.split("\n").filter(line => line.startsWith("-") && !line.startsWith("---"))).toHaveLength(6);
  });
}, 240_000);

mac("CH-10 a diff of more than the bound of lines or bytes is cut and says so", async () => {
  await changing(async world => {
    await world.write("long.txt", Array.from({ length: 2_500 }, (_, index) => `old ${index}`).join("\n") + "\n");
    await world.write("wide.txt", `${"x".repeat(300_000)}\n`);
    await world.git("add", "-A");
    await world.git("commit", "-q", "-m", "big");
    await world.write("long.txt", Array.from({ length: 2_500 }, (_, index) => `new ${index}`).join("\n") + "\n");
    await world.write("wide.txt", `${"y".repeat(300_000)}\n`);
    const id = await world.chat();
    const long = await (await world.diff(id, "Project", "long.txt")).json() as Diff;
    expect(long.cut).toBe(true);
    expect(long.text.split("\n").filter((_, index, all) => index < all.length - (long.text.endsWith("\n") ? 1 : 0))).toHaveLength(1_000);
    const wide = await (await world.diff(id, "Project", "wide.txt")).json() as Diff;
    expect(wide.cut).toBe(true);
    expect(wide.text.length).toBeLessThanOrEqual(200 * 1024);
    expect(wide.text.length).toBeGreaterThan(100 * 1024);
  });
}, 240_000);

mac("CH-11 a path the listing does not have is not found, and reads nothing", async () => {
  await changing(async world => {
    await world.write(".gitignore", "ignored.txt\n");
    await world.write("ignored.txt", "secret\n");
    await world.write("a.txt", "changed\n");
    const id = await world.chat();
    for (const path of ["ignored.txt", "../outside", "../../etc/passwd", "/etc/passwd", "missing.txt", "src", "src/", ".git", ".git/config", "", "./a.txt", "a.txt/"]) {
      const answer = await world.diff(id, "Project", path);
      expect({ path, status: answer.status }).toEqual({ path, status: 404 });
      expect(await answer.text()).not.toContain("secret");
    }
    // The folder must be one this chat's commands ran in: another share of the same repository kind, with a change in it, is not read for this chat.
    const other = join(world.home, "Other");
    await mkdir(other, { recursive: true });
    const inOther = async (...args: string[]) => { const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: other, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" }); await spawned.exited; };
    await writeFile(join(other, "o.txt"), "one\n");
    await inOther("init", "-q"); await inOther("add", "-A"); await inOther("commit", "-q", "-m", "first");
    await writeFile(join(other, "o.txt"), "two\n");
    expect((await world.f.api("/api/folders", "POST", { path: "~/Other", access: "readWrite" })).status).toBe(201);
    expect((await world.diff(id, "Other", "o.txt")).status).toBe(404);
    expect((await world.changes(id)).folders.map(folder => folder.id)).toEqual(["Project"]);
    expect((await world.diff(id, "Elsewhere", "a.txt")).status).toBe(404);
    expect((await world.diff(id, "Project", "a.txt")).status).toBe(200);
  });
}, 240_000);

mac("CH-12 odd names are listed and can be diffed, tracked or not: spaces, quotes, a new line, dashes, unicode, shell words, names git reads as patterns or as revisions, and a rename between two of them", async () => {
  await changing(async world => {
    const { git, write } = world;
    // Tracked (so that the diff is by pathspec) and then changed: the names git would read as a glob, as magic or as a revision if it were let to.
    const tracked = ["*.txt", ":(top)x.txt", ":!y.txt", "[ab].txt", "-rf", "--help", "with space.txt", "HEAD", "main"];
    // New (so that the diff is of a file git does not know): the rest. A file called "-" is read by `git diff --no-index` as the standard input unless it is given as a path.
    const fresh = ["quo\"te.txt", "single'quote.txt", "new\nline.txt", "-rf2", "--help2", "-", "ünï©ode.txt", "$(touch pwned).txt", "a;b.txt", "back`tick`.txt", "*.md", ":(top)z.txt", "dir with space/inner.txt", "tab\there.txt"];
    for (const name of tracked) await write(name, `old content of ${JSON.stringify(name)}\n`);
    await write("rename me.txt", "same words in the renamed file\nsecond line\nthird line\nfourth line\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "odd names");
    for (const name of tracked) await write(name, `content of ${JSON.stringify(name)}\n`);
    await git("mv", "rename me.txt", "renamed; $(x) 'to'.txt");
    for (const name of fresh) await write(name, `content of ${JSON.stringify(name)}\n`);
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder!.files.map(file => file.path).sort()).toEqual([...tracked, ...fresh, "renamed; $(x) 'to'.txt"].sort());
    for (const name of [...tracked, ...fresh]) {
      const diff = await (await world.diff(id, "Project", name)).json() as Diff;
      expect({ name, text: diff.text.includes(`+content of ${JSON.stringify(name)}`), files: diff.text.split("\n").filter(line => line.startsWith("diff --git")).length }).toEqual({ name, text: true, files: 1 });
    }
    const renamed = await (await world.diff(id, "Project", "renamed; $(x) 'to'.txt")).json() as Diff;
    expect(renamed.text).toContain("rename from rename me.txt");
    // Names are shown as they are, not as octal escapes.
    expect((await (await world.diff(id, "Project", "ünï©ode.txt")).json() as Diff).text).toContain("a/ünï©ode.txt");
    expect(existsSync(join(world.project, "pwned"))).toBe(false);
    expect(existsSync(join(world.project, "pwned.txt"))).toBe(false);
    expect(existsSync(join(world.project, "x"))).toBe(false);
  });
}, 240_000);

mac("CH-13 reading changes writes nothing: not the index, not an object, not a file in the folder, even when the index is stale and even if the sandbox would allow a write", async () => {
  for (const writable of [false, true]) {
    await changing(async world => {
      const { project } = world;
      await world.write("a.txt", "changed\n");
      // A tracked file whose time moved on, so that a plain `git status` would refresh the index.
      const later = new Date(Date.now() + 5_000);
      await utimes(join(project, "b.txt"), later, later);
      const before = await snapshot(project);
      const id = await world.chat();
      const [folder] = (await world.changes(id)).folders;
      expect(folder!.files.map(file => file.path)).toEqual(["a.txt"]);
      await world.diff(id, "Project", "a.txt");
      expect(await snapshot(project)).toEqual(before);
    }, { extra: writable ? { OPENOX_CHANGES_WRITABLE: "1" } : {} });
  }
}, 240_000);

mac("CH-14 programs the repository's own configuration names for git to run are not run", async () => {
  await changing(async world => {
    const { git, project, write } = world;
    // Each would run for a long time if git called it; the bound is a few seconds.
    const hostile = join(project, "hostile.sh");
    await writeFile(hostile, "#!/bin/sh\nsleep 30\n");
    await chmod(hostile, 0o755);
    await git("config", "core.fsmonitor", hostile);
    await git("config", "diff.external", hostile);
    await git("config", "diff.hostile.textconv", hostile);
    await git("config", "core.pager", hostile);
    await git("config", "core.untrackedCache", "true");
    await write(".gitattributes", "*.txt diff=hostile\n");
    await write("a.txt", "changed\n");
    await write("fresh.txt", "new\n");
    const started = Date.now();
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).toMatchObject({ git: true });
    expect(folder).not.toHaveProperty("error");
    expect(byPath(folder!.files)["a.txt"]).toMatchObject({ status: "modified" });
    const diff = await (await world.diff(id, "Project", "a.txt")).json() as Diff;
    expect(diff.text).toContain("+changed");
    const untracked = await (await world.diff(id, "Project", "fresh.txt")).json() as Diff;
    expect(untracked.text).toContain("+new");
    expect(Date.now() - started).toBeLessThan(25_000);
  }, { extra: { OPENOX_CHANGES_MAX_MS: "4000" } });
}, 240_000);

mac("CH-14b the git directory can't be pointed at another place: a `commondir` file would bring in a configuration of the agent's own, and a filter in it would hide a file rewritten to the same size", async () => {
  await changing(async world => {
    const { git, project, write } = world;
    const original = "echo SAFE-CONTENT-1\n";
    await write("deploy.sh", original);
    await git("add", "deploy.sh");
    await git("commit", "-q", "-m", "deploy");
    // What a command could do if the sandbox let it write inside `.git` (it guards `hooks`, `config` and `info`, not `commondir`): a copy of the git directory with one more section in its
    // configuration, a clean filter that prints what git expects and, as it runs, leaves a mark; `commondir` to take the configuration from there; and an attribute that selects the filter.
    await Bun.$`cp -R ${join(project, ".git")} ${join(project, "evil")}`.quiet();
    await write("safe.orig", original);
    const mark = join(project, "filter-ran");
    await appendFile(join(project, "evil/config"), `[filter "hide"]\n\tclean = touch ${mark}; cat ${join(project, "safe.orig")}\n`);
    await writeFile(join(project, ".git/commondir"), "../evil\n");
    await write(".gitattributes", "deploy.sh filter=hide\n");
    // The same size, a later time: only its content says that it changed, and a filter would say that it did not.
    await write("deploy.sh", "echo HACKED-CONTENT\n");
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).not.toHaveProperty("error");
    expect(byPath(folder!.files)["deploy.sh"]).toMatchObject({ status: "modified", added: 1, deleted: 1 });
    expect(existsSync(mark)).toBe(false);
    expect((await (await world.diff(id, "Project", "deploy.sh")).json() as Diff).text).toContain("+echo HACKED-CONTENT");
    expect(existsSync(mark)).toBe(false);
  }, { extra: { OPENOX_CHANGES_WRITABLE: "1" } });
}, 240_000);

mac("CH-14c a filter the person's own configuration defines still runs, in the sandbox, so that a file a filter turns into something else is compared as git compares it", async () => {
  await changing(async world => {
    const { git, project, write } = world;
    // A clean filter that upper-cases, as the committed content is upper case: the working file is lower case, and it is unchanged to git.
    await write("shout.txt", "HELLO FROM THE FILTER\n");
    await write(".gitattributes", "shout.txt filter=shout\n");
    await git("config", "filter.shout.clean", "tr a-z A-Z");
    await git("add", "-A");
    await git("commit", "-q", "-m", "filtered");
    await write("shout.txt", "hello from the filter\n");
    await write("other.txt", "changed\n");
    const later = new Date(Date.now() + 5_000);
    await utimes(join(project, "shout.txt"), later, later);
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).not.toHaveProperty("error");
    expect(folder!.files.map(file => file.path)).toEqual(["other.txt"]);
  });
}, 240_000);

mac("CH-14d a filter defined in a file the person's configuration includes is not run: that file is not guarded, and the agent can write it", async () => {
  await changing(async world => {
    const { git, project, write } = world;
    const original = "echo SAFE-CONTENT-1\n";
    await write("deploy.sh", original);
    await write("slow.txt", "slow one\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "deploy");
    // The person's own configuration pulls in a file of the project's (a documented way to share settings). The agent cannot write `.git/config`, but it can write that file, and name a filter in it:
    // one that prints what git expects, so that a file rewritten to the same size is not seen, and one that never answers.
    await git("config", "--local", "include.path", "../.gitconfig");
    await write("safe.orig", original);
    const mark = join(project, "filter-ran");
    await write(".gitconfig", `[filter "hide"]\n\tclean = touch ${mark}; cat ${join(project, "safe.orig")}\n[filter "slow"]\n\tprocess = sleep 30\n`);
    await write(".gitattributes", "deploy.sh filter=hide\nslow.txt filter=slow\n");
    await write("deploy.sh", "echo HACKED-CONTENT\n");
    await write("slow.txt", "slow two\n");
    const started = Date.now();
    const id = await world.chat();
    const [folder] = (await world.changes(id)).folders;
    expect(folder).not.toHaveProperty("error");
    expect(byPath(folder!.files)["deploy.sh"]).toMatchObject({ status: "modified", added: 1, deleted: 1 });
    expect(byPath(folder!.files)["slow.txt"]).toMatchObject({ status: "modified" });
    expect(existsSync(mark)).toBe(false);
    expect((await (await world.diff(id, "Project", "deploy.sh")).json() as Diff).text).toContain("+echo HACKED-CONTENT");
    expect(existsSync(mark)).toBe(false);
    expect(Date.now() - started).toBeLessThan(25_000);
  }, { extra: { OPENOX_CHANGES_WRITABLE: "1", OPENOX_CHANGES_MAX_MS: "4000" } });
}, 240_000);

mac("CH-14e a filter in an included file whose name has a byte that is no UTF-8 cannot be set to nothing, so the folder is not read (and one with a name that is UTF-8, accents included, still is)", async () => {
  const original = "echo SAFE-CONTENT-1\n";
  const setup = async (world: World, name: Buffer) => {
    const { git, project, write } = world;
    await write("deploy.sh", original);
    await git("add", "-A");
    await git("commit", "-q", "-m", "deploy");
    await git("config", "--local", "include.path", "../.gitconfig");
    await write("safe.orig", original);
    const mark = join(project, "filter-ran");
    // A name is carried to git as text in an environment variable, which cannot hold a byte that is not UTF-8; a filter named so would stay in force if the Host went on.
    await writeFile(join(project, ".gitconfig"), Buffer.concat([Buffer.from("[filter \""), name, Buffer.from(`"]\n\tclean = touch ${mark}; cat ${join(project, "safe.orig")}\n`)]));
    await writeFile(join(project, ".gitattributes"), Buffer.concat([Buffer.from("deploy.sh filter="), name, Buffer.from("\n")]));
    await write("deploy.sh", "echo HACKED-CONTENT\n");
    return mark;
  };
  await changing(async world => {
    const mark = await setup(world, Buffer.from([0x66, 0xff, 0x67]));
    const [folder] = (await world.changes(await world.chat())).folders;
    expect(folder).toMatchObject({ git: true, error: "failed", files: [], more: 0 });
    expect(existsSync(mark)).toBe(false);
  }, { extra: { OPENOX_CHANGES_WRITABLE: "1" } });
  await changing(async world => {
    const mark = await setup(world, Buffer.from("fïlter-é"));
    const [folder] = (await world.changes(await world.chat())).folders;
    expect(folder).not.toHaveProperty("error");
    expect(byPath(folder!.files)["deploy.sh"]).toMatchObject({ status: "modified", added: 1, deleted: 1 });
    expect(existsSync(mark)).toBe(false);
  }, { extra: { OPENOX_CHANGES_WRITABLE: "1" } });
}, 240_000);

mac("CH-15 the profile git runs under can read the share and write the scratch folder, and cannot write the share", async () => {
  const { sandboxProfile, runSandboxed } = await import("../../../../../apps/linux/src/vm/coding");
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-profile-")));
  try {
    const folder = join(home, "Project"), scratch = join(home, "scratch");
    await mkdir(join(scratch, "tmp"), { recursive: true });
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "kept.txt"), "kept\n");
    const places = { folder, scratch, home, dataRoot: join(home, "data"), network: false };
    const run = (command: string, readOnly: boolean) => runSandboxed({ cwd: folder, command, profile: sandboxProfile({ ...places, readOnly }), env: { PATH: "/usr/bin:/bin", HOME: scratch, TMPDIR: join(scratch, "tmp") },
      marker: crypto.randomUUID(), signal: new AbortController().signal, timeoutMs: 20_000 });
    const readOnly = await run("cat kept.txt; echo made > made.txt; echo $?; echo ok > \"$TMPDIR/scratch.txt\"; echo $?", true);
    expect(readOnly.output).toContain("kept");
    expect(existsSync(join(folder, "made.txt"))).toBe(false);
    expect(existsSync(join(scratch, "tmp/scratch.txt"))).toBe(true);
    // Without the option the same command can write the share, which is what a command may.
    const writable = await run("echo made > made.txt", false);
    expect(writable.exitCode).toBe(0);
    expect(existsSync(join(folder, "made.txt"))).toBe(true);
  } finally { await rm(home, { recursive: true, force: true }); }
}, 120_000);

mac("CH-15b the git the Host runs cannot write the share and cannot reach the network (a stand-in tries both)", async () => {
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-git-")));
  const hits: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => { hits.push(new URL(request.url).pathname); return new Response("hello"); } });
  // It answers `true` (so that the folder reads as a repository) only if its write into the share failed; it tries the local server too.
  const fake = join(stand, "git");
  await writeFile(fake, `#!/bin/sh\nif ( : > ./ox-wrote ) 2>/dev/null; then echo false; else echo true; fi\n/usr/bin/curl -s --max-time 3 http://127.0.0.1:${server.port}/probe >/dev/null 2>&1\nexit 0\n`);
  await chmod(fake, 0o755);
  try {
    await changing(async world => {
      const id = await world.chat();
      const [folder] = (await world.changes(id)).folders;
      expect(folder).toMatchObject({ git: true });
      expect(existsSync(join(world.project, "ox-wrote"))).toBe(false);
    }, { extra: { OX_TEST_GIT: fake } });
    expect(hits).toEqual([]);
  } finally { server.stop(true); await rm(stand, { recursive: true, force: true }); }
}, 240_000);

mac("CH-16 a git that never ends is stopped at the bound, the folder says so, and nothing of it is left", async () => {
  // Outside the temporary folders, which the sandbox hides, so that the stand-in can be run at all.
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-git-")));
  const fake = join(stand, "git"), marker = stand.slice(stand.lastIndexOf("/") + 1);
  await writeFile(fake, "#!/bin/sh\nsleep 6123\n");
  await chmod(fake, 0o755);
  try {
    await changing(async world => {
      const id = await world.chat();
      const started = Date.now();
      const [folder] = (await world.changes(id)).folders;
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(folder).toMatchObject({ git: false, files: [], error: "timedOut" });
      await world.until(async () => { const running = await Bun.$`/bin/ps -A -o command=`.text(); return !running.includes(marker) && !running.includes("sleep 6123"); }, "the process to be gone", 15_000);
    }, { extra: { OX_TEST_GIT: fake, OPENOX_CHANGES_MAX_MS: "1500" } });
  } finally { await rm(stand, { recursive: true, force: true }); }
}, 240_000);

test("CH-17 the relay refuses both routes", () => {
  expect(relayDecision("GET", "/api/conversations/5/changes", false)).toBe(403);
  expect(relayDecision("GET", "/api/conversations/5/changes/diff", false)).toBe(403);
  // And the card's own route as before.
  expect(relayDecision("GET", "/api/conversations/5/commands", false)).toBe(403);
});

mac("CH-18 ten reads at once run git once, a later read sees what changed, and a share taken away is not found", async () => {
  await changing(async world => {
    const { f } = world;
    await world.write("a.txt", "changed\n");
    const id = await world.chat();
    const reader = f.host.folderChanges as { runs: number };
    // What one listing costs, then ten at once after the reuse time has passed: the same.
    let mark = reader.runs;
    await world.changes(id);
    const one = reader.runs - mark;
    expect(one).toBeGreaterThan(0);
    await Bun.sleep(600);
    mark = reader.runs;
    const answers = await Promise.all(Array.from({ length: 10 }, () => world.changes(id)));
    expect(new Set(answers.map(answer => JSON.stringify(answer.folders))).size).toBe(1);
    expect(reader.runs - mark).toBe(one);
    // Within the reuse time nothing runs again; after it, a change is seen.
    mark = reader.runs;
    await world.changes(id);
    expect(reader.runs - mark).toBe(0);
    await world.write("b.txt", "also changed\n");
    await Bun.sleep(600);
    expect((await world.changes(id)).folders[0]!.files.map(file => file.path)).toEqual(["a.txt", "b.txt"]);
    expect(reader.runs - mark).toBe(one);
    expect((await f.api("/api/folders/Project", "DELETE")).status).toBeLessThan(300);
    expect((await world.f.api(`/api/conversations/${id}/changes`)).status).toBe(404);
  }, { extra: { OPENOX_CHANGES_REUSE_MS: "400" } });
}, 240_000);

mac("CH-19 a share taken away and another folder shared under the same id is not read for a chat that ran in the first", async () => {
  await changing(async world => {
    const { f, home } = world;
    await world.write("a.txt", "changed\n");
    const id = await world.chat();
    expect((await world.changes(id)).folders[0]!.files.map(file => file.path)).toEqual(["a.txt"]);
    // Another repository with the same name in another place, with a file of its own that is none of this chat's business.
    const elsewhere = join(home, "Elsewhere", "Project");
    await mkdir(elsewhere, { recursive: true });
    const there = async (...args: string[]) => { const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: elsewhere, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" }); await spawned.exited; };
    await writeFile(join(elsewhere, "kept.txt"), "one\n");
    await there("init", "-q"); await there("add", "-A"); await there("commit", "-q", "-m", "first");
    await writeFile(join(elsewhere, "personal-secret.txt"), "private\n");
    expect((await f.api("/api/folders/Project", "DELETE")).status).toBeLessThan(300);
    expect((await f.api("/api/folders", "POST", { path: "~/Elsewhere/Project", access: "readWrite" })).status).toBe(201);
    // The id is free again, so the new share has it.
    expect((await f.json<any>("/api/folders")).folders.map((folder: { id: string }) => folder.id)).toEqual(["Project"]);
    expect((await f.api(`/api/conversations/${id}/changes`)).status).toBe(404);
    const answer = await world.diff(id, "Project", "personal-secret.txt");
    expect(answer.status).toBe(404);
    expect(await answer.text()).not.toContain("private");
    // A chat that does run in the new share reads it.
    const next = await world.chat();
    expect((await world.changes(next)).folders[0]!.files.map(file => file.path)).toEqual(["personal-secret.txt"]);
    // One request whose first command ran in the share that is gone and a later one in the new share under the same id: the share that exists is the latest command's.
    const log = f.host.commands!;
    log.ask(id, "one-request", { purpose: "Step", folder: "Project", folderId: "Project", folderPath: join(home, "Project"), command: "first" });
    log.ask(id, "one-request", { purpose: "Step", folder: "Project", folderId: "Project", folderPath: elsewhere, command: "second" });
    expect((await world.changes(id)).folders[0]!.files.map(file => file.path)).toEqual(["personal-secret.txt"]);
  });
}, 240_000);

mac("CH-20 a read after a command has ended is not answered from a listing taken before it wrote, even within the reuse time", async () => {
  await changing(async world => {
    const { f, project } = world;
    const id = await world.chat();
    // A new request's command is asked for and starts, and a screen reads: nothing has changed yet.
    const handle = f.host.commands!.ask(id, "a-later-request", { purpose: "Build", folder: "Project", folderId: "Project", folderPath: project, command: "make" });
    handle.started();
    expect((await world.changes(id)).folders[0]!.files).toEqual([]);
    // It writes a file at its end and ends, long before the reuse time has passed.
    await world.write("late.txt", "written at the end\n");
    handle.ended({ exitCode: 0, durationMs: 900, truncated: false, output: "" });
    expect((await world.changes(id)).folders[0]!.files.map(file => file.path)).toEqual(["late.txt"]);
    // And reads that follow, with nothing changed in between, still share one run.
    const reader = f.host.folderChanges as { runs: number };
    const mark = reader.runs;
    await Promise.all([world.changes(id), world.changes(id), world.changes(id)]);
    expect(reader.runs).toBe(mark);
  }, { extra: { OPENOX_CHANGES_REUSE_MS: "60000" } });
}, 240_000);

mac("CH-21 changes of state while a folder is being read cost one more reading, not one for each", async () => {
  const stand = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-git-")));
  const fake = join(stand, "git");
  // A git that is slow and answers what the reader asks first, so that the folder reads as a repository with nothing changed.
  await writeFile(fake, "#!/bin/sh\ncase \"$*\" in *is-inside-work-tree*) echo true;; esac\nsleep 0.4\nexit 0\n");
  await chmod(fake, 0o755);
  try {
    await changing(async world => {
      const { f, project } = world;
      const id = await world.chat();
      const reader = f.host.folderChanges as { runs: number };
      const log = f.host.commands!;
      const place = { purpose: "Step", folder: "Project", folderId: "Project", folderPath: project };
      // What one reading costs.
      log.ask(id, "storm", { ...place, command: "first" }).started();
      let mark = reader.runs;
      await world.changes(id);
      const one = reader.runs - mark;
      expect(one).toBeGreaterThan(0);
      // A change of state before each of seven readings, the first when none runs and the rest while one does.
      mark = reader.runs;
      const readings: Promise<unknown>[] = [];
      for (let step = 0; step < 7; step++) {
        log.ask(id, "storm", { ...place, command: `step ${step}` }).started();
        readings.push(world.changes(id));
        await Bun.sleep(60);
      }
      await Promise.all(readings);
      // The first reading, and one more that waited for it and was shared by the rest.
      expect(reader.runs - mark).toBe(2 * one);
    }, { extra: { OX_TEST_GIT: fake, OPENOX_CHANGES_REUSE_MS: "60000" } });
  } finally { await rm(stand, { recursive: true, force: true }); }
}, 240_000);

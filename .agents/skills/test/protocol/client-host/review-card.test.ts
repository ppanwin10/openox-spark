import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { relayDecision } from "../../../../../apps/linux/src/remote-access/relay-list";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0113 (OPENOX_REVIEW_CARD, needs OPENOX_CHANGES_COMMITTED): a finished request comes back as one review card. Real git, a real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Status = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
type ChangeFile = { path: string; status: Status; added?: number; deleted?: number; binary?: true; from?: string };
type Committed = { commits: { hash: string; subject: string }[]; moreCommits: number; files: ChangeFile[]; more: number; partial?: true; error?: string };
type RepoChanges = { id: string; folder: string; inside?: string; git: boolean; branch?: string | null; files: ChangeFile[]; more: number; committed?: Committed; error?: string };
type ReviewChanges = { now: number; canBranch: boolean; folders: RepoChanges[] };
type Diff = { path: string; binary: boolean; cut: boolean; text: string };
type Answer = { verdict: "approved" | "changes" | "skipped"; at: number; comment?: string; comments?: number };
type Card = { entry: number; request: string; at: number; outcome: "completed" | "stopped" | "failed"; repos: { id: string; folder: string; inside?: string; branch?: string | null }[];
  commits: number; files: number; added: number; deleted: number; uncommitted: number; ran: { total: number; failed: number; last?: { purpose: string; state: string; exitCode?: number | null } };
  quiet?: true; answer?: Answer; seen?: { page: string; at: number; commit?: string; problems?: number }[] };
/** A command of a request: `cwd` is a folder inside the share (none: the share's root). */
type Step = string | { cwd?: string; command?: string };
type World = { f: Fixture; home: string; project: string;
  git(dir: string, ...args: string[]): Promise<string>;
  write(path: string, text: string): Promise<void>;
  /** A repository in a folder of the share with its files and one commit "first". */
  repo(dir: string, files?: Record<string, string>): Promise<void>;
  /** One request, in a new chat or in the chat `chat`: the agent runs the steps in order; the review card has been tried for when it returns. */
  request(steps: Step[], chat?: number, options?: { failing?: true }): Promise<number>;
  /** What the model will do the next time it is asked, without a message being sent (a follow-up that the Host starts). */
  script(steps: Step[]): void;
  /** The model's next `execute` is this source, written by hand (it may ask the person); `results` holds what each `execute` returned. */
  raw(source: string): void;
  results: string[];
  /** Sends "go" in a new chat or in the chat `chat` and returns the chat's id without waiting for the request to end. */
  send(chat?: number): Promise<number>;
  /** The question the request waits on, once it has asked. */
  asked(id: number): Promise<{ id: string; prompt: string; options: string[]; allowsCustomAnswer?: boolean }>;
  reply(id: number, promptId: string, answer: string): Promise<Response>;
  answer(id: number, entry: number, body: object): Promise<Response>;
  /** What the model was sent, request by request. */
  sent: Wire[][];
  /** The review cards of a chat, in order, with the index of each among the chat's items and the index of the last text. */
  cards(id: number): Promise<Card[]>;
  items(id: number): Promise<any[]>;
  settled(id: number): Promise<void>;
  changes(id: number, entry: number, query?: { range?: string }): Promise<Response>;
  diff(id: number, entry: number, query: { folder?: string; inside?: string; scope?: string; range?: string; path: string }): Promise<Response>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const identity = ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];

async function reviewing(work: (world: World) => Promise<void>, options: { extra?: Record<string, string> } = {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-review-home-")));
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
      const sources: string[] = [], results: string[] = [], sent: Wire[][] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        sent.push(messages);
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
      const items = async (id: number) => (await f.json<any>(`/api/conversations/${id}`)).blocks.flatMap((block: any) => block.kind.items ?? []);
      const cards = async (id: number) => (await items(id)).flatMap((item: any) => item.reviewCard ? [item.reviewCard as Card] : []);
      const commands = () => f.host.commands!;
      const settled = async (id: number) => {
        await until(() => !!commands().list(id).commands.length && commands().list(id).endedAt !== null, "the request's end");
        await (f.host as unknown as { reviewIdle(): Promise<void> }).reviewIdle();
      };
      const script = (steps: Step[]) => {
        const runs = steps.map(step => typeof step === "string" ? { cwd: step } : step).map(({ cwd, command }) =>
          `out.r.push(await ox.code.run({ purpose: "Step", folder: "Project", command: ${JSON.stringify(command ?? "true")}${cwd ? `, cwd: ${JSON.stringify(cwd)}` : ""} }).then(value => value, error => ({ error: error.code, message: error.message })));`);
        sources.push(`const out = { r: [] }; ${runs.join("\n")}\nreturn "R:" + JSON.stringify(out) + ":R";`);
      };
      const request = async (steps: Step[], chat?: number, run: { failing?: true } = {}) => {
        const before = results.length;
        script(steps);
        const id = chat ?? (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > before, "the commands to finish");
        if (!run.failing) for (const one of JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!).r) expect(one.exitCode).toBe(0);
        await settled(id);
        return id;
      };
      const answer = (id: number, entry: number, body: object) => f.api(`/api/conversations/${id}/review/${entry}`, "POST", body);
      const raw = (source: string) => { sources.push(source); };
      const send = async (chat?: number) => {
        const id = chat ?? (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        return id;
      };
      const asked = async (id: number) => {
        let pending: any;
        await until(async () => (pending = (await f.json<any>(`/api/conversations/${id}`)).pendingPrompt) !== undefined && pending !== null, "the question");
        return pending as { id: string; prompt: string; options: string[]; allowsCustomAnswer?: boolean };
      };
      const reply = (id: number, promptId: string, text: string) => f.api(`/api/conversations/${id}/respond`, "POST", { promptId, answer: text });
      const query = (values: Record<string, string | undefined>) => new URLSearchParams(Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [[key, value]])).toString();
      const changes = (id: number, entry: number, q: { range?: string } = {}) => f.api(`/api/conversations/${id}/review/${entry}/changes?${query(q)}`);
      const diff = (id: number, entry: number, q: { folder?: string; inside?: string; scope?: string; range?: string; path: string }) =>
        f.api(`/api/conversations/${id}/review/${entry}/changes/diff?${query({ folder: "Project", ...q })}`);
      await work({ f, home, project, git, write, repo, request, script, raw, results, send, asked, reply, answer, sent, cards, items, settled, changes, diff, until });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1", OPENOX_CHANGES_COMMITTED: "1",
      OPENOX_REVIEW_CARD: "1", OPENOX_CHANGES_REUSE_MS: "50", ...options.extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

const commit = (name: string, text: string, subject: string) => `echo ${JSON.stringify(text)} > ${name} && git add -A && git commit -qm ${JSON.stringify(subject)}`;

mac("RW-01 with the gate off, and with it on but without OPENOX_CHANGES_COMMITTED, a request that commits adds no card and the review routes are not there", async () => {
  const gates: Record<string, string>[] = [{ OPENOX_REVIEW_CARD: "0" }, { OPENOX_CHANGES_COMMITTED: "0" }];
  for (const extra of gates) {
    await reviewing(async world => {
      await world.repo("clock");
      const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "The agent commits") }]);
      expect(await world.cards(id)).toEqual([]);
      expect((await world.changes(id, 1)).status).toBe(404);
    }, { extra });
  }
}, 240_000);

mac("RW-02 a request that commits twice and leaves a file uncommitted ends with one card after the agent's last message, which the model is never sent", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") },
      { cwd: "clock", command: `echo b > b.txt && echo a2 >> a.txt && git add -A && git commit -qm Two && echo c > c.txt` }]);
    const cards = await world.cards(id);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ outcome: "completed", commits: 2, files: 2, added: 3, deleted: 0, uncommitted: 1,
      repos: [{ id: "Project", folder: "Project", inside: "clock", branch: "main" }], ran: { total: 2, failed: 0, last: { purpose: "Step", state: "done", exitCode: 0 } } });
    expect(cards[0]!.repos[0]).not.toHaveProperty("place");
    expect(cards[0]!.repos[0]).not.toHaveProperty("base");
    const items = await world.items(id);
    const reply = items.findIndex(item => item.text === "DONE"), card = items.findIndex(item => item.reviewCard);
    expect(reply).toBeGreaterThanOrEqual(0);
    expect(card).toBeGreaterThan(reply);
    // A later request in the chat sends the model what the chat said, and the card is not part of it.
    await world.request([{ cwd: "clock", command: commit("d.txt", "d", "Three") }], id);
    expect(JSON.stringify(world.sent.at(-1))).not.toContain("reviewCard");
    expect(JSON.stringify(world.sent.at(-1))).not.toContain("ox.review");
    expect(await world.cards(id)).toHaveLength(2);
  });
}, 240_000);

mac("RW-03 a request that changed nothing, one in a folder that is not a repository, and the same request ending twice add at most one card", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    expect(await world.cards(await world.request([{ cwd: "clock", command: "true" }]))).toEqual([]);
    // The share's root is not a repository: a file written there is nobody's change to review.
    expect(await world.cards(await world.request([{ command: "echo loose > loose.txt" }]))).toEqual([]);
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    expect(card).toBeTruthy();
    const again = await (world.f.host as unknown as { reviewCard(id: number, outcome: object, request: string): Promise<unknown> }).reviewCard(id, { outcome: "completed" }, card!.request);
    expect(again).toBeUndefined();
    expect(await world.cards(id)).toHaveLength(1);
    // A later request that runs no command at all (a question answered in words) adds no card, though the earlier request's changes are the last the Host saw; its notice is the reply's.
    const settled = async () => { await Bun.sleep(700); await (world.f.host as unknown as { reviewIdle(): Promise<void> }).reviewIdle(); };
    await world.request([], id);
    await settled();
    expect(await world.cards(id)).toHaveLength(1);
    await world.request([], id);
    await settled();
    expect(await world.cards(id)).toHaveLength(1);
  });
}, 240_000);

mac("RW-03c files that were uncommitted before the request are not its change: a request that only reads adds no card, one that adds a file counts that file, and one that writes a file that was already uncommitted counts it", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    // The person's own work in the repository, from before any request: a new file, and a change to a tracked one.
    await world.write("clock/notes.txt", "not finished\n");
    await world.write("clock/readme.txt", "hello\nand something the person added\n");
    await Bun.sleep(30);
    const id = await world.request([{ cwd: "clock", command: "ls && git status --short" }]);
    expect(await world.cards(id)).toEqual([]);
    // A file of the request's own: the card says one file is not committed, and not three.
    await world.request([{ cwd: "clock", command: "echo made > made.txt" }], id);
    const [first] = await world.cards(id);
    expect(first).toMatchObject({ commits: 0, uncommitted: 1 });
    // Another request: what it writes into a file that was already uncommitted is its change (made.txt, from the request before, is not).
    await world.request([{ cwd: "clock", command: "echo more >> notes.txt" }], id);
    const second = (await world.cards(id))[1]!;
    expect(second).toMatchObject({ commits: 0, uncommitted: 1 });
    // A tracked file it deletes (one the person had changed) is its change as well: git now says deleted, not modified.
    await world.request([{ cwd: "clock", command: "rm readme.txt" }], id);
    expect((await world.cards(id))[2]).toMatchObject({ uncommitted: 1 });
  });
}, 240_000);

mac("RW-04 a request the person stops with changes made, and a finished one with a command that failed, come back as cards that say so", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    // The agent commits, then a command that goes on is stopped by the person: the card says stopped, with the commit that was made.
    world.script([{ cwd: "clock", command: commit("a.txt", "a", "One") }, { cwd: "clock", command: "sleep 60" }]);
    const id = (await world.f.json<any>("/api/conversations", "POST", {})).id as number;
    await world.f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
    await world.until(() => world.f.host.commands!.list(id).commands.some(entry => entry.command === "sleep 60" && entry.state === "running"), "the long command to run");
    await world.f.json(`/api/conversations/${id}/stop`, "POST", {});
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy, "the chat to be free");
    await world.settled(id);
    const [stopped] = await world.cards(id);
    expect(stopped).toMatchObject({ outcome: "stopped", commits: 1, files: 1, ran: { total: 2, last: { state: "stopped" } } });
    expect((await world.changes(id, stopped!.entry)).status).toBe(200);
    // A request that ends well but had a command fail on the way: the card is a finished one, and counts the failure and says what the last command came to.
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }, { cwd: "clock", command: "exit 3" }], id, { failing: true });
    const cards = await world.cards(id);
    expect(cards).toHaveLength(2);
    expect(cards[1]).toMatchObject({ outcome: "completed", commits: 1, ran: { total: 2, failed: 1, last: { state: "failed", exitCode: 3 } } });
  });
}, 240_000);

mac("RW-05 the cards stay in their place in the chat's history, after other requests and after the Host restarts", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    const before = await world.cards(id);
    expect(before.map(card => card.commits)).toEqual([1, 1]);
    expect(before[0]!.entry).toBeLessThan(before[1]!.entry);
    await world.f.restart();
    expect(await world.cards(id)).toEqual(before);
    const items = await world.items(id);
    const replies = items.flatMap((item, index) => item.text === "DONE" ? [index] : []), placed = items.flatMap((item, index) => item.reviewCard ? [index] : []);
    expect(placed[0]!).toBeGreaterThan(replies[0]!);
    expect(placed[0]!).toBeLessThan(replies[1]!);
    expect(placed[1]!).toBeGreaterThan(replies[1]!);
  });
}, 240_000);

mac("RW-06 the changes of a card are its own request's, read from where that request began to where it ended, after a later request has been made in the chat", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [first] = await world.cards(id);
    await world.request([{ cwd: "clock", command: `${commit("b.txt", "b", "Two")} && echo loose > loose.txt` }], id);
    const view = await (await world.changes(id, first!.entry)).json() as ReviewChanges;
    expect(view.folders).toHaveLength(1);
    expect(view.folders[0]).toMatchObject({ id: "Project", folder: "Project", inside: "clock", git: true, branch: "main" });
    expect(view.folders[0]!.committed!.commits.map(item => item.subject)).toEqual(["One"]);
    expect(view.folders[0]!.committed!.files).toEqual([{ path: "a.txt", status: "added", added: 1, deleted: 0 }]);
    // What is not committed is read as it is now: the file the later request left.
    expect(view.folders[0]!.files).toEqual([{ path: "loose.txt", status: "untracked" }]);
    const diff = await (await world.diff(id, first!.entry, { inside: "clock", scope: "committed", range: "request", path: "a.txt" })).json() as Diff;
    expect(diff.text).toContain("\n+a\n");
  });
}, 240_000);

mac("RW-07 the range 'request' is what the request committed and 'branch' is every commit since the branch left the default branch; on the default branch there is no branch range", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    await world.git("clock", "checkout", "-q", "-b", "ox/clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    const [, second] = await world.cards(id);
    const request = await (await world.changes(id, second!.entry, { range: "request" })).json() as ReviewChanges;
    expect(request.canBranch).toBe(true);
    expect(request.folders[0]!.committed!.commits.map(item => item.subject)).toEqual(["Two"]);
    const branch = await (await world.changes(id, second!.entry, { range: "branch" })).json() as ReviewChanges;
    expect(branch.folders[0]!.committed!.commits.map(item => item.subject)).toEqual(["Two", "One"]);
    expect(branch.folders[0]!.committed!.files.map(file => file.path).sort()).toEqual(["a.txt", "b.txt"]);
    // A file only the first request touched, read in the branch range.
    const first = await (await world.diff(id, second!.entry, { inside: "clock", scope: "committed", range: "branch", path: "a.txt" })).json() as Diff;
    expect(first.text).toContain("\n+a\n");
    expect((await world.diff(id, second!.entry, { inside: "clock", scope: "committed", range: "request", path: "a.txt" })).status).toBe(404);
  });
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "On main") }]);
    const [card] = await world.cards(id);
    const view = await (await world.changes(id, card!.entry, { range: "branch" })).json() as ReviewChanges;
    expect(view.canBranch).toBe(false);
    expect(view.folders[0]!.committed!.commits.map(item => item.subject)).toEqual(["On main"]);
  });
}, 240_000);

mac("RW-10 what is not a card of this chat, a share that is gone and a file git did not list are not found", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const other = await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    const [card] = await world.cards(id), [otherCard] = await world.cards(other);
    expect((await world.changes(id, 999_999)).status).toBe(404);
    // A real entry of the chat that is not a card: the person's message.
    const first = (await world.f.json<any>(`/api/conversations/${id}`)).blocks.find((block: any) => block.kind.type === "userText")?.kind.entry as number | undefined;
    expect(first).toBeDefined();
    expect((await world.changes(id, first!)).status).toBe(404);
    // Another chat's card, asked about in this chat.
    expect((await world.changes(id, otherCard!.entry)).status).toBe(404);
    expect((await world.changes(other, card!.entry)).status).toBe(404);
    expect((await world.diff(id, card!.entry, { inside: "clock", scope: "committed", range: "request", path: "nothing.txt" })).status).toBe(404);
    expect((await world.diff(id, card!.entry, { inside: "clock", scope: "committed", range: "request", path: "../a.txt" })).status).toBe(404);
    expect((await world.diff(id, card!.entry, { folder: "Other", inside: "clock", scope: "committed", range: "request", path: "a.txt" })).status).toBe(404);
    expect((await world.changes(id, card!.entry, { range: "nonsense" })).status).toBe(400);
    expect((await world.f.api("/api/folders/Project", "DELETE")).status).toBe(200);
    const gone = await world.changes(id, card!.entry);
    expect(gone.status).toBe(404);
    expect((await gone.json() as { error?: string }).error ?? "").toMatch(/shared any more/);
  });
}, 240_000);

mac("RW-08 Approve is a yes for this request's work, once: with and without a comment; answered again it is refused, the agent gets no turn, and the next finished request asks again", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    const asked = world.sent.length;
    const approved = await world.answer(id, card!.entry, { verdict: "approved", comment: "Nice, thank you" });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ answer: { verdict: "approved", comment: "Nice, thank you" } });
    expect((await world.cards(id))[0]!.answer).toMatchObject({ verdict: "approved", comment: "Nice, thank you" });
    expect((await world.answer(id, card!.entry, { verdict: "approved" })).status).toBe(409);
    expect((await world.answer(id, card!.entry, { verdict: "skipped" })).status).toBe(409);
    expect((await world.cards(id))[0]!.answer).toMatchObject({ verdict: "approved", comment: "Nice, thank you" });
    expect(world.sent.length).toBe(asked);
    // The next finished request asks again; an approval without a comment carries none.
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    const cards = await world.cards(id);
    expect(cards).toHaveLength(2);
    expect(cards[1]!.answer ?? null).toBeNull();
    expect((await world.answer(id, cards[1]!.entry, { verdict: "approved" })).status).toBe(200);
    expect((await world.cards(id))[1]!.answer).toEqual({ verdict: "approved", at: expect.any(Number) });
    // Another chat's card is not this chat's to answer.
    const other = await world.request([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect((await world.answer(other, card!.entry, { verdict: "approved" })).status).toBe(404);
  });
}, 240_000);

mac("RW-08c three answers to one card at the same moment (two devices, or a double press): one is recorded and the others are refused, and what the card keeps is that one", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    const asked = world.sent.length;
    const replies = await Promise.all([world.answer(id, card!.entry, { verdict: "approved", comment: "first" }), world.answer(id, card!.entry, { verdict: "skipped" }),
      world.answer(id, card!.entry, { verdict: "approved", comment: "third" })]);
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 409, 409]);
    const winner = await replies.find(reply => reply.status === 200)!.json() as { answer: Answer };
    expect((await world.cards(id))[0]!.answer).toEqual(winner.answer);
    expect(world.sent.length).toBe(asked);
  });
}, 240_000);

mac("RW-08b an answer that is not one of the three, a comment that is not text or is too long, a card that is not there, and comments that are not well formed are refused and leave the card open", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    const refused = async (body: object, status: number, entry = card!.entry) => expect((await world.answer(id, entry, body)).status).toBe(status);
    await refused({ verdict: "maybe" }, 400);
    await refused({}, 400);
    await refused({ verdict: "approved", comment: 5 }, 400);
    await refused({ verdict: "approved", comment: "x".repeat(4_001) }, 413);
    await refused({ verdict: "changes", comment: "x", comments: [{ path: "a.txt" }] }, 400);
    await refused({ verdict: "changes", comment: "x", comments: [{ path: "a.txt", text: 3 }] }, 400);
    await refused({ verdict: "changes", comments: Array.from({ length: 51 }, () => ({ path: "a.txt", text: "t" })) }, 400);
    await refused({ verdict: "approved" }, 404, 999_999);
    expect((await world.cards(id))[0]!.answer ?? null).toBeNull();
  });
}, 240_000);

mac("RW-09 Request changes needs a comment, sends it to the chat as the person's message with the comments on files listed, and the follow-up it starts gets a card of its own", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    expect((await world.answer(id, card!.entry, { verdict: "changes" })).status).toBe(400);
    expect((await world.answer(id, card!.entry, { verdict: "changes", comment: "   " })).status).toBe(400);
    expect((await world.cards(id))[0]!.answer ?? null).toBeNull();
    const before = world.sent.length;
    world.script([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    const response = await world.answer(id, card!.entry, { verdict: "changes", comment: "Make it bigger", comments: [{ path: "a.txt", text: "Rename this" }, { path: "b.txt", text: "A typo" }] });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ answer: { verdict: "changes", comment: "Make it bigger", comments: 2 } });
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.sent.length > before, "the follow-up to run");
    await world.settled(id);
    const said = world.sent.slice(before).flat().filter(message => message.role === "user").map(message => textOf(message.content)).find(text => text.includes("changes requested"));
    expect(said).toContain("About clock, changes requested:");
    expect(said).toContain("Make it bigger");
    expect(said).toContain("Comments on files:");
    expect(said).toContain("- a.txt: Rename this");
    expect(said).toContain("- b.txt: A typo");
    const cards = await world.cards(id);
    expect(cards).toHaveLength(2);
    expect(cards[0]!.answer).toMatchObject({ verdict: "changes", comment: "Make it bigger", comments: 2 });
    expect(cards[1]).toMatchObject({ commits: 1, outcome: "completed" });
    expect((await world.answer(id, card!.entry, { verdict: "changes", comment: "again" })).status).toBe(409);
  });
}, 240_000);

mac("RW-09b Request changes that the Host cannot send (the chat's model is gone) is refused before anything is recorded: the card stays open, and the same words can be sent when it can", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    const profile = world.f.host.profile as unknown as { ready(chat: number): Promise<void> };
    const ready = profile.ready.bind(profile);
    profile.ready = async () => { throw new Error("Choose an available model for this conversation"); };
    const sent = world.sent.length;
    try {
      const refused = await world.answer(id, card!.entry, { verdict: "changes", comment: "Please add a test" });
      expect(refused.status).toBeGreaterThanOrEqual(400);
    } finally { profile.ready = ready; }
    expect((await world.cards(id))[0]!.answer ?? null).toBeNull();
    expect(world.sent.length).toBe(sent);
    world.script([{ cwd: "clock", command: commit("t.txt", "t", "Add a test") }]);
    expect((await world.answer(id, card!.entry, { verdict: "changes", comment: "Please add a test" })).status).toBe(200);
    await world.until(async () => world.sent.length > sent, "the follow-up to run");
    await world.settled(id);
    expect((await world.cards(id))[0]!.answer).toMatchObject({ verdict: "changes", comment: "Please add a test" });
  });
}, 240_000);

mac("RW-18 the relay: the review's changes and diff are refused through it, and Request changes sent through it makes the chat relay work (so the follow-up cannot run commands) while one sent at home makes it the person's own again", async () => {
  expect(relayDecision("GET", "/api/conversations/5/review/7/changes", false)).toBe(403);
  expect(relayDecision("GET", "/api/conversations/5/review/7/changes/diff", false)).toBe(403);
  // The answers themselves are like a message or an answered card: allowed.
  expect(relayDecision("POST", "/api/conversations/5/review/7", false)).not.toBe(403);
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const { token } = await world.f.host.devices.add("Relay phone", "cli");
    // As the relay's listener hands a request to the Host: the same route, with the channel it came by recorded.
    const through = async (card: number, body: object) => {
      const request = new Request(`${world.f.origin}/api/conversations/${id}/review/${card}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: world.f.origin }, body: JSON.stringify(body) });
      requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
      return handleAPI(world.f.host, request, new URL(request.url));
    };
    const commits = async () => Number((await world.git("clock", "rev-list", "--count", "HEAD")).trim());
    // An answer that sends nothing marks nothing.
    const [first] = await world.cards(id);
    expect((await through(first!.entry, { verdict: "approved" })).status).toBe(200);
    expect(world.f.host.relayChats.has(id)).toBe(false);
    // Request changes through the relay: the follow-up is relay work, and its command is refused.
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    const second = (await world.cards(id))[1]!;
    const before = await commits(), asked = world.sent.length;
    world.script([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect((await through(second.entry, { verdict: "changes", comment: "Add c" })).status).toBe(200);
    expect(world.f.host.relayChats.has(id)).toBe(true);
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.sent.length > asked, "the follow-up to end");
    await Bun.sleep(500);
    expect(await commits()).toBe(before);
    // At home the person's own request makes the chat theirs again, and so does their own answer.
    await world.request([{ cwd: "clock", command: commit("d.txt", "d", "Four") }], id);
    const third = (await world.cards(id)).at(-1)!;
    world.f.host.relayChats.add(id);
    const askedAtHome = world.sent.length;
    world.script([{ cwd: "clock", command: commit("e.txt", "e", "Five") }]);
    expect((await world.answer(id, third.entry, { verdict: "changes", comment: "Add e" })).status).toBe(200);
    expect(world.f.host.relayChats.has(id)).toBe(false);
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.sent.length > askedAtHome, "the follow-up to end");
    await world.settled(id);
    expect(await commits()).toBe(before + 2);
  });
}, 300_000);

mac("RW-15 Skip answers the card with nothing said and nothing sent, and its changes can still be read", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [card] = await world.cards(id);
    const asked = world.sent.length;
    const skipped = await world.answer(id, card!.entry, { verdict: "skipped", comment: "not kept", comments: [{ path: "a.txt", text: "not kept" }] });
    expect(skipped.status).toBe(200);
    expect((await world.cards(id))[0]!.answer).toEqual({ verdict: "skipped", at: expect.any(Number) });
    expect(world.sent.length).toBe(asked);
    const view = await (await world.changes(id, card!.entry)).json() as ReviewChanges;
    expect(view.folders[0]!.committed!.commits.map(item => item.subject)).toEqual(["One"]);
  });
}, 240_000);

mac("RW-12 the notice a finished request sends says what changed and that it is ready to review, in both languages, and says what it always did when the card only informs or the gate is off", async () => {
  const notices = (world: World, id: number) => world.f.json<{ notifications: { tag: string; targetUrl: string; body: { en: string; "zh-Hans": string } }[] }>("/api/notifications").then(read => read.notifications.filter(notice => notice.tag === `conversation-${id}`));
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }, { cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    const [first] = await world.f.until(() => notices(world, id), list => list.length > 0);
    expect(first!.body).toEqual({ en: "clock: 2 files changed, ready to review", "zh-Hans": "clock：2 个文件有更改，等你审阅" });
    expect(first!.targetUrl).toBe(`/#/c/${id}`);
    // Only a file left uncommitted: it says that.
    await world.request([{ cwd: "clock", command: "echo c > c.txt" }], id);
    // With the setting on Allow the card informs and asks nothing, and the notice is the one of a finished request.
    expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.review", policy: "allow" })).status).toBeLessThan(300);
    await world.request([{ cwd: "clock", command: commit("d.txt", "d", "Four") }], id);
    const all = await world.f.until(() => notices(world, id), list => list.length === 3);
    expect(all).toHaveLength(3);
    const said = all.map(notice => notice.body.en);
    expect(said.filter(text => /ready to review/.test(text)).sort()).toEqual(["clock: 1 file not committed, ready to review", "clock: 2 files changed, ready to review"]);
    expect(said.filter(text => !/ready to review/.test(text))).toEqual(["DONE"]);
  });
  // With the gate off a finished request's notice is as it was.
  await reviewing(async world => {
    await world.repo("clock");
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const [only] = await world.f.until(() => notices(world, id), list => list.length > 0);
    expect(only!.body.en).toBe("DONE");
  }, { extra: { OPENOX_REVIEW_CARD: "0" } });
}, 300_000);

mac("RW-13 the conversation list marks a chat whose latest asking card is unanswered, until it is approved, changes are requested or it is skipped; a quiet card and no card are not marked", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const marked = async (id: number) => (await world.f.json<any>("/api/conversations")).items.find((item: any) => item.id === id)?.review === true;
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    expect(await marked(id)).toBe(true);
    const [first] = await world.cards(id);
    expect((await world.answer(id, first!.entry, { verdict: "approved" })).status).toBe(200);
    expect(await marked(id)).toBe(false);
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    expect(await marked(id)).toBe(true);
    // Two cards wait: answering the older leaves the mark, answering the newer takes it away.
    await world.request([{ cwd: "clock", command: commit("c.txt", "c", "Three") }], id);
    const [, second, third] = await world.cards(id);
    expect((await world.answer(id, second!.entry, { verdict: "skipped" })).status).toBe(200);
    expect(await marked(id)).toBe(true);
    const before = world.sent.length;
    world.script([{ cwd: "clock", command: commit("d.txt", "d", "Four") }]);
    expect((await world.answer(id, third!.entry, { verdict: "changes", comment: "More" })).status).toBe(200);
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.sent.length > before, "the follow-up");
    await world.settled(id);
    expect(await marked(id)).toBe(true);
    const fourth = (await world.cards(id)).at(-1)!;
    expect((await world.answer(id, fourth.entry, { verdict: "approved" })).status).toBe(200);
    expect(await marked(id)).toBe(false);
    // Nothing to review, nothing marked.
    const quiet = await world.request([{ cwd: "clock", command: "true" }]);
    expect(await marked(quiet)).toBe(false);
  });
}, 300_000);

mac("RW-13b a chat branched from one that has a card waiting does not inherit the mark; its own cards and answers set and clear it as in any chat", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const marked = async (id: number) => (await world.f.json<any>("/api/conversations")).items.find((item: any) => item.id === id)?.review === true;
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    expect(await marked(id)).toBe(true);
    const message = (await world.f.json<any>(`/api/conversations/${id}`)).blocks.find((block: any) => block.kind.type === "userText").kind.entry as number;
    const branched = (await world.f.json<{ id: number }>(`/api/conversations/${id}/branch`, "POST", { entry: message })).id;
    expect((await world.f.json<any>("/api/conversations")).items.some((item: any) => item.id === branched)).toBe(true);
    expect(await marked(branched)).toBe(false);
    expect(await marked(id)).toBe(true);
  });
}, 300_000);

mac("RW-16 'Review finished work' is a permission, Ask by default: Allow adds a quiet card nothing asks of and nothing marks, Block adds none, Ask again asks; the Coding group has the row only with the gate", async () => {
  await reviewing(async world => {
    const rows = async () => (await world.f.json<any>("/api/permissions/@muse")).objects.coding[0].actions as { id: string; label: string; effective: string; scope: string }[];
    expect((await rows()).find(row => row.id === "ox.code.review")).toMatchObject({ label: "Review finished work", effective: "ask", scope: "fallback" });
    const put = async (policy: string | null) => expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.review", policy })).status).toBe(200);
    await world.repo("clock");
    const marked = async (id: number) => (await world.f.json<any>("/api/conversations")).items.find((item: any) => item.id === id)?.review === true;
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    expect((await world.cards(id))[0]!.quiet).toBeUndefined();
    await put("allow");
    expect((await rows()).find(row => row.id === "ox.code.review")).toMatchObject({ effective: "allow", scope: "action" });
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    const second = (await world.cards(id))[1]!;
    expect(second).toMatchObject({ quiet: true, commits: 1, answer: null });
    expect((await world.answer(id, second.entry, { verdict: "approved" })).status).toBe(409);
    expect((await world.changes(id, second.entry)).status).toBe(200);
    const quietOnly = await world.request([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect(await marked(quietOnly)).toBe(false);
    await put("block");
    await world.request([{ cwd: "clock", command: commit("d.txt", "d", "Four") }], id);
    expect(await world.cards(id)).toHaveLength(2);
    await put(null);
    await world.request([{ cwd: "clock", command: commit("e.txt", "e", "Five") }], id);
    const cards = await world.cards(id);
    expect(cards).toHaveLength(3);
    expect(cards[2]!.quiet).toBeUndefined();
  });
  await reviewing(async world => {
    const ids = (await world.f.json<any>("/api/permissions/@muse")).objects.coding[0].actions.map((action: { id: string }) => action.id);
    expect(ids).toEqual(["ox.code.run", "ox.code.start"]);
  }, { extra: { OPENOX_REVIEW_CARD: "0" } });
}, 300_000);

// Decision 0113 §3 (AQ): the agent asks in the middle of a request that changes a repository.
const run = (cwd: string, command: string) => `await ox.code.run({ purpose: "Step", folder: "Project", cwd: ${JSON.stringify(cwd)}, command: ${JSON.stringify(command)} })`;
const choose = (body: string, options: string[]) => `await ox.user.choose({ purpose: "Ask", body: ${JSON.stringify(body)}, options: ${JSON.stringify(options)} })`;
const said = (world: World) => JSON.parse(/R:(.*):R/s.exec(world.results.at(-1)!)![1]!) as Record<string, any>;

mac("AQ-02 AQ-03 a question asked in the middle of a request waits for the person with no review card yet; the answer reaches the agent as it was given, and the request ends with one card that counts what ran before and after it", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    world.raw(`const out = {}; out.one = ${run("clock", commit("a.txt", "a", "One"))}; out.chosen = ${choose("Which storage should the app use?", ["Local file (recommended)", "A database"])};`
      + ` out.two = ${run("clock", commit("b.txt", "b", "Two"))}; return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    const question = await world.asked(id);
    expect(question).toMatchObject({ prompt: "Which storage should the app use?", options: ["Local file (recommended)", "A database"], allowsCustomAnswer: true });
    expect((await world.f.json<any>(`/api/conversations/${id}`)).busy).toBe(true);
    expect(await world.cards(id)).toEqual([]);
    expect((await world.reply(id, question.id, "Local file (recommended)")).status).toBe(200);
    const ended = async (count: number) => world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.results.length === count, "the request to end");
    await ended(1);
    await world.settled(id);
    expect(said(world).chosen).toBe("Local file (recommended)");
    const first = await world.cards(id);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ outcome: "completed", commits: 2, files: 2, ran: { total: 2, failed: 0 }, answer: null });

    // The person's own words are the answer as typed.
    world.raw(`const out = {}; out.chosen = ${choose("Which file name?", ["clock.json", "times.json"])}; out.three = ${run("clock", commit("c.txt", "c", "Three"))}; return "R:" + JSON.stringify(out) + ":R";`);
    await world.send(id);
    const second = await world.asked(id);
    expect(await world.cards(id)).toHaveLength(1);
    expect((await world.reply(id, second.id, "Call it times.json, sorted by day")).status).toBe(200);
    await ended(2);
    await world.settled(id);
    expect(said(world).chosen).toBe("Call it times.json, sorted by day");
    const cards = await world.cards(id);
    expect(cards).toHaveLength(2);
    expect(cards[1]).toMatchObject({ commits: 1, ran: { total: 1, failed: 0 } });
  });
}, 300_000);

mac("AQ-04 a need is a question with the options \"I've done it\" and \"Skip\": the agent receives the one the person tapped, as written, and each request ends with its card", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    const need = (name: string) => `const out = {}; out.need = ${choose("Please install Node 20 on your Mac, then tell me.", ["I've done it", "Skip"])}; out.run = ${run("clock", commit(name, name, `Add ${name}`))}; return "R:" + JSON.stringify(out) + ":R";`;
    world.raw(need("a.txt"));
    const id = await world.send();
    const done = await world.asked(id);
    expect(done).toMatchObject({ prompt: "Please install Node 20 on your Mac, then tell me.", options: ["I've done it", "Skip"], allowsCustomAnswer: true });
    expect((await world.reply(id, done.id, "I've done it")).status).toBe(200);
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.results.length === 1, "the first request to end");
    await world.settled(id);
    expect(said(world).need).toBe("I've done it");
    world.raw(need("b.txt"));
    await world.send(id);
    const skipped = await world.asked(id);
    expect((await world.reply(id, skipped.id, "Skip")).status).toBe(200);
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.results.length === 2, "the second request to end");
    await world.settled(id);
    expect(said(world).need).toBe("Skip");
    expect((await world.cards(id)).map(card => card.commits)).toEqual([1, 1]);
  });
}, 300_000);

mac("AQ-05 a question waiting while the Host restarts is not left answering nothing: the chat is free, a late answer is refused plainly, and the cards of earlier requests are as they were", async () => {
  await reviewing(async world => {
    await world.repo("clock");
    world.raw(`const out = {}; out.one = ${run("clock", commit("a.txt", "a", "One"))}; return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.results.length === 1, "the first request to end");
    await world.settled(id);
    const before = await world.cards(id);
    expect(before).toHaveLength(1);
    world.raw(`const out = {}; out.two = ${run("clock", commit("b.txt", "b", "Two"))}; out.chosen = ${choose("Which name?", ["clock.json", "times.json"])}; return "R:" + JSON.stringify(out) + ":R";`);
    await world.send(id);
    const question = await world.asked(id);
    await world.f.restart();
    const view = await world.f.json<any>(`/api/conversations/${id}`);
    expect(view.pendingPrompt ?? null).toBeNull();
    expect(view.busy).toBe(false);
    const late = await world.reply(id, question.id, "times.json");
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ error: "This request is no longer waiting for an answer" });
    expect((await world.cards(id)).slice(0, 1)).toEqual(before);
  });
}, 300_000);

// Decision 0113 §5 (CAP, OPENOX_CODE_CAPTURE): the pictures a request took come back on its card.
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Clock</title></head><body style="margin:0;background:#123456;color:#fff"><h1>Time clock</h1></body></html>`;
const capture = (args: object) => `await ox.code.capture({ purpose: "Look at it", folder: "Project", ...${JSON.stringify(args)} })`;
/** A picture of each page, in order; every second one is taken at another size. */
const looks = (pages: string[]) => pages.map((path, index) => `out.p${index} = ${capture({ path, ...index % 2 ? { width: 800, height: 400 } : {} })};`).join(" ");
const picture = (world: World, id: number, entry: number, n: number | string) => world.f.api(`/api/conversations/${id}/review/${entry}/picture/${n}`);
const ended = (world: World, id: number, count: number) => world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy && world.results.length === count, "the request to end");
const stored = async (world: World, path: string) => new Uint8Array(await (await world.f.host.profile.openFile(path.replace(/^\//, ""))).file.arrayBuffer());
const withCapture = { OPENOX_CODE_CAPTURE: "1" };

mac("CAP-08 the pictures a request took come back on its card, oldest first, with the page, the time and the commit they were taken at, and are served as the files that were saved; with the gate off they are not shown", async () => {
  await reviewing(async world => {
    await world.repo("clock", { "index.html": html, "second.html": html });
    world.raw(`const out = {}; out.run = ${run("clock", commit("a.txt", "a", "One"))}; ${looks(["clock/index.html", "clock/second.html"])} return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await ended(world, id, 1);
    await world.settled(id);
    const out = said(world);
    expect([out.p0.error, out.p1.error]).toEqual([undefined, undefined]);
    const head = (await world.git("clock", "rev-parse", "--short=7", "HEAD")).trim();
    const [card] = await world.cards(id);
    expect(card!.seen).toEqual([{ page: "clock/index.html", at: expect.any(Number), commit: head }, { page: "clock/second.html", at: expect.any(Number), commit: head }]);
    expect(card!.seen![0]!.at).toBeLessThan(card!.seen![1]!.at);
    expect(Math.abs(card!.seen![1]!.at - Date.now())).toBeLessThan(120_000);
    // The page is sent neither where a file is nor its hash.
    expect(Object.keys(card!.seen![0]!).sort()).toEqual(["at", "commit", "page"]);

    // What is served is the file that was saved, picture by picture (the second was taken at another size).
    const served = await Promise.all([0, 1].map(n => picture(world, id, card!.entry, n)));
    expect(served.map(response => [response.status, response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("x-content-type-options")]))
      .toEqual([[200, "image/png", "no-store", "nosniff"], [200, "image/png", "no-store", "nosniff"]]);
    const bodies = await Promise.all(served.map(response => response.arrayBuffer().then(buffer => new Uint8Array(buffer))));
    for (const [n, body] of bodies.entries()) expect(Buffer.from(body).equals(Buffer.from(await stored(world, out[`p${n}`].path)))).toBe(true);
    expect(bodies.map(body => [...body.slice(0, 4)])).toEqual([[0x89, 0x50, 0x4e, 0x47], [0x89, 0x50, 0x4e, 0x47]]);
    expect(bodies.map(body => { const view = new DataView(body.buffer); return [view.getUint32(16), view.getUint32(20)]; })).toEqual([[780, 1688], [1600, 800]]);
    // A picture that is not on the card, a number that is not one, a card that is not there and another chat are not found.
    for (const [chat, entry, n] of [[id, card!.entry, 2], [id, card!.entry, "-1"], [id, card!.entry, "01"], [id, card!.entry, "1.5"], [id, card!.entry, "x"], [id, card!.entry + 1, 0], [id + 1000, card!.entry, 0]] as const)
      expect([chat, entry, n, (await picture(world, chat, entry, n)).status]).toEqual([chat, entry, n, 404]);
    // The pictures are the person's own files, which the relay serves already as the chat's files, so the route is not refused there; what the card keeps of the changes still is.
    expect(relayDecision("GET", `/api/conversations/${id}/review/${card!.entry}/picture/0`, false)).toBe("allow");
    expect(relayDecision("GET", `/api/conversations/${id}/review/${card!.entry}/changes`, false)).toBe(403);
  }, { extra: withCapture });

  // With the gate off nothing is marked, and the card of the same kind of request has no pictures.
  await reviewing(async world => {
    await world.repo("clock", { "index.html": html });
    const id = await world.request([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    expect(world.f.host.captureMarks).toBeUndefined();
    const [card] = await world.cards(id);
    expect(card).not.toHaveProperty("seen");
    expect((await picture(world, id, card!.entry, 0)).status).toBe(404);
  });
}, 300_000);

mac("CAP-08b a picture the agent writes over, in the request or after the card was made, is not the Host's: the first is left off the card, the second is no longer served though the card still lists it", async () => {
  await reviewing(async world => {
    await world.repo("clock", { "index.html": html, "second.html": html, "third.html": html });
    const overwrite = (path: string) => `await ox.fs.write({ purpose: "Replace", path: ${path}, content: "not the capture any more" });`;
    world.raw(`const out = {}; out.run = ${run("clock", commit("a.txt", "a", "One"))}; ${looks(["clock/index.html", "clock/second.html", "clock/third.html"])} ${overwrite("out.p2.path")} return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await ended(world, id, 1);
    await world.settled(id);
    const first = said(world).p0.path as string;
    // The third picture was written over before the request ended: the card lists the other two.
    const [card] = await world.cards(id);
    expect(card!.seen!.map(item => item.page)).toEqual(["clock/index.html", "clock/second.html"]);
    expect((await picture(world, id, card!.entry, 0)).status).toBe(200);
    world.raw(`const out = {}; ${overwrite(JSON.stringify(first))} return "R:" + JSON.stringify(out) + ":R";`);
    await world.send(id);
    await ended(world, id, 2);
    expect(new TextDecoder().decode(await stored(world, first))).toBe("not the capture any more");
    expect((await picture(world, id, card!.entry, 0)).status).toBe(404);
    expect((await picture(world, id, card!.entry, 1)).status).toBe(200);
    expect((await world.cards(id))[0]!.seen).toHaveLength(2);
  }, { extra: withCapture });
}, 300_000);

mac("CAP-08d a card that names a file that is not a picture this chat's Host took (another chat's picture, one too large) serves nothing", async () => {
  await reviewing(async world => {
    await world.repo("clock", { "index.html": html });
    world.raw(`const out = {}; out.run = ${run("clock", commit("a.txt", "a", "One"))}; ${looks(["clock/index.html"])} return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await ended(world, id, 1);
    await world.settled(id);
    const [card] = await world.cards(id);
    const real = (await world.f.host.profile.reviewCards(id))[0]!.card;
    expect((await picture(world, id, card!.entry, 0)).status).toBe(200);
    // The same card, with its picture's place and hash, in another chat: the picture is not that chat's.
    const other = (await world.f.json<any>("/api/conversations", "POST", {})).id as number;
    const copied = await world.f.host.profile.reviewCard(other, { ...real, request: "copied" });
    expect((await picture(world, other, copied, 0)).status).toBe(404);
    // A file of this chat named as a picture is, but not when it is larger than a picture may be.
    const big = new Uint8Array(6 * 1024 * 1024).fill(7), place = `conversations/${id}/capture-big-20240101000000000.png`;
    await world.f.host.profile.writeFile(place, big);
    const sha = new Bun.CryptoHasher("sha256").update(big).digest("hex");
    const forged = await world.f.host.profile.reviewCard(id, { ...real, request: "forged", seen: [{ path: place, sha, page: "clock/index.html", at: Date.now() }] });
    expect((await picture(world, id, forged, 0)).status).toBe(404);
    const small = new Uint8Array([0x89, 0x50, 0x4e, 0x47]), smallPlace = `conversations/${id}/capture-small-20240101000000000.png`;
    await world.f.host.profile.writeFile(smallPlace, small);
    const fine = await world.f.host.profile.reviewCard(id, { ...real, request: "forged-small", seen: [{ path: smallPlace, sha: new Bun.CryptoHasher("sha256").update(small).digest("hex"), page: "clock/index.html", at: Date.now() }] });
    expect((await picture(world, id, fine, 0)).status).toBe(200);
  }, { extra: withCapture });
}, 300_000);

mac("CAP-08c a card lists the last four pictures of its own request: not more, not an earlier request's, and none on a quiet card", async () => {
  await reviewing(async world => {
    const pages = ["p1", "p2", "p3", "p4", "p5"].map(name => `clock/${name}.html`);
    await world.repo("clock", Object.fromEntries([...pages.map(path => [path.slice("clock/".length), html]), ["index.html", html]]));
    world.raw(`const out = {}; out.run = ${run("clock", commit("a.txt", "a", "One"))}; ${looks(pages)} return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await ended(world, id, 1);
    await world.settled(id);
    expect((await world.cards(id))[0]!.seen!.map(item => item.page)).toEqual(pages.slice(1));

    // A later request that commits and takes no picture does not list the earlier request's.
    await world.request([{ cwd: "clock", command: commit("b.txt", "b", "Two") }], id);
    expect((await world.cards(id))[1]).not.toHaveProperty("seen");

    // A quiet card (Allow) is one line: it lists no picture, and none is served for it.
    expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.review", policy: "allow" })).status).toBe(200);
    world.raw(`const out = {}; out.run = ${run("clock", commit("c.txt", "c", "Three"))}; ${looks(["clock/index.html"])} return "R:" + JSON.stringify(out) + ":R";`);
    await world.send(id);
    await ended(world, id, 3);
    await world.settled(id);
    const quiet = (await world.cards(id))[2]!;
    expect(quiet.quiet).toBe(true);
    expect(quiet).not.toHaveProperty("seen");
    expect((await picture(world, id, quiet.entry, 0)).status).toBe(404);
  }, { extra: withCapture });
}, 300_000);

const trouble = `<!doctype html><html><head><meta charset="utf-8"><title>Clock</title></head><body><img src="missing.png"><script>console.error("boom")</script></body></html>`;

mac("CAP-08e a picture taken with trouble (a file the page could not load, an error it logged) says how many on its card and a clean one says nothing; the copy of the card in a chat branched from this one lists no picture, which are not its own", async () => {
  await reviewing(async world => {
    await world.repo("clock", { "index.html": html, "bad.html": trouble });
    world.raw(`const out = {}; out.run = ${run("clock", commit("a.txt", "a", "One"))}; ${looks(["clock/index.html", "clock/bad.html"])} return "R:" + JSON.stringify(out) + ":R";`);
    const id = await world.send();
    await ended(world, id, 1);
    await world.settled(id);
    const [card] = await world.cards(id);
    expect(card!.seen!.map(item => [item.page, item.problems])).toEqual([["clock/index.html", undefined], ["clock/bad.html", 2]]);
    expect(card!.seen![0]).not.toHaveProperty("problems");
    const message = (await world.f.json<any>(`/api/conversations/${id}`)).blocks.find((block: any) => block.kind.type === "userText").kind.entry as number;
    const branched = (await world.f.json<{ id: number }>(`/api/conversations/${id}/branch`, "POST", { entry: message })).id;
    const copies = await world.cards(branched);
    expect(copies).toHaveLength(1);
    expect(copies[0]).not.toHaveProperty("seen");
    expect((await picture(world, branched, copies[0]!.entry, 0)).status).toBe(404);
    expect((await picture(world, id, card!.entry, 1)).status).toBe(200);
  }, { extra: withCapture });
}, 300_000);

// Decision 0114 (AC, OPENOX_REVIEW_CARRY): what the person approved "for this task" stays approved for the follow-up that Request changes on that request's card starts, and for nothing else.
const withCarry = { OPENOX_REVIEW_CARRY: "1" };
/** The command permission as the person finds it (Ask), which these cases need: the world allows it for the other cases. */
const asking = async (world: World) => expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: null })).status).toBe(200);
/** The request ends with no card having asked anything: a question that comes up fails the case at once, and says what was asked. */
const unasked = (world: World, id: number, count: number) => world.until(async () => {
  const view = await world.f.json<any>(`/api/conversations/${id}`);
  if (view.pendingPrompt) throw new Error(`The agent asked: ${view.pendingPrompt.prompt}`);
  return !view.busy && world.results.length === count;
}, "the request to end");
/** A first request that commits, approved "for this task" on its card; its review card comes back. */
async function approvedForTask(world: World, name: string) {
  await asking(world);
  await world.repo("clock");
  world.script([{ cwd: "clock", command: commit(`${name}.txt`, name, "One") }]);
  const id = await world.send();
  const first = await world.asked(id);
  expect(first.options).toEqual(["Approve", "Approve for this task", "Always approve", "Deny"]);
  expect((await world.reply(id, first.id, "Approve for this task")).status).toBe(200);
  await ended(world, id, 1);
  await world.settled(id);
  return { id, card: (await world.cards(id))[0]! };
}

mac("AC-01 Request changes on a card whose request was approved for the task starts a follow-up that runs its commands with no card, and its own card comes back", async () => {
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add b" })).status).toBe(200);
    await unasked(world, id, 2);
    await world.settled(id);
    const cards = await world.cards(id);
    expect(cards.map(item => [item.commits, item.answer?.verdict])).toEqual([[1, "changes"], [1, undefined]]);
    // The follow-up's own request is the next one the person can ask for changes to, with the same approval again.
    world.script([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect((await world.answer(id, cards[1]!.entry, { verdict: "changes", comment: "Add c" })).status).toBe(200);
    await unasked(world, id, 3);
    await world.settled(id);
    expect((await world.cards(id)).map(item => item.commits)).toEqual([1, 1, 1]);
  }, { extra: withCarry });
}, 300_000);

mac("AC-02 without the gate, and after a message the person types instead, the follow-up asks again", async () => {
  // The gate off: the approval was for the one request.
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add b" })).status).toBe(200);
    const again = await world.asked(id);
    expect(again.options).toContain("Approve for this task");
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
  });
  // The gate on: only Request changes carries it; a message typed in the same chat is a new task.
  await reviewing(async world => {
    const { id } = await approvedForTask(world, "a");
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    await world.send(id);
    const again = await world.asked(id);
    expect(again.options).toContain("Approve for this task");
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
  }, { extra: withCarry });
}, 300_000);

mac("AC-03 an approval once, an older card, and a card answered long after do not carry: only the latest request's approval for the task, within two hours (here 0.3 seconds)", async () => {
  // Approved once, not for the task: nothing to carry.
  await reviewing(async world => {
    await asking(world);
    await world.repo("clock");
    world.script([{ cwd: "clock", command: commit("a.txt", "a", "One") }]);
    const id = await world.send();
    const first = await world.asked(id);
    expect((await world.reply(id, first.id, "Approve")).status).toBe(200);
    await ended(world, id, 1);
    await world.settled(id);
    const [card] = await world.cards(id);
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    expect((await world.answer(id, card!.entry, { verdict: "changes", comment: "Add b" })).status).toBe(200);
    const again = await world.asked(id);
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
  }, { extra: withCarry });
  // An older card: a later request of the chat asked again and was approved once, so the first request's approval is no longer the chat's latest.
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    await world.send(id);
    const second = await world.asked(id);
    expect((await world.reply(id, second.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
    await world.settled(id);
    world.script([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add c" })).status).toBe(200);
    const third = await world.asked(id);
    expect((await world.reply(id, third.id, "Approve")).status).toBe(200);
    await ended(world, id, 3);
  }, { extra: withCarry });
  // An older card, though a later request was approved for the task too: what is handed over is the later request's, for the later request's card.
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    await world.send(id);
    const second = await world.asked(id);
    expect((await world.reply(id, second.id, "Approve for this task")).status).toBe(200);
    await ended(world, id, 2);
    await world.settled(id);
    world.script([{ cwd: "clock", command: commit("c.txt", "c", "Three") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add c" })).status).toBe(200);
    const third = await world.asked(id);
    expect((await world.reply(id, third.id, "Approve")).status).toBe(200);
    await ended(world, id, 3);
  }, { extra: withCarry });
  // Answered long after the request ended: the approval has lapsed.
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    await Bun.sleep(600);
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add b" })).status).toBe(200);
    const again = await world.asked(id);
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
  }, { extra: { ...withCarry, OX_TEST_CARRY_TTL_MS: "300" } });
}, 300_000);

mac("AC-04 changing a rule in Settings withdraws the approval that was kept for the follow-up: Request changes on the card then asks again", async () => {
  await reviewing(async world => {
    const { id, card } = await approvedForTask(world, "a");
    // The person sets the command permission to Ask, hoping to take back what they approved for the task.
    expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "ask" })).status).toBe(200);
    world.script([{ cwd: "clock", command: commit("b.txt", "b", "Two") }]);
    expect((await world.answer(id, card.entry, { verdict: "changes", comment: "Add b" })).status).toBe(200);
    const again = await world.asked(id);
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await ended(world, id, 2);
  }, { extra: withCarry });
}, 300_000);

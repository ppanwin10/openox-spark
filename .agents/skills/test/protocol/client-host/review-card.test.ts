import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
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
  quiet?: true; answer?: Answer };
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
      const query = (values: Record<string, string | undefined>) => new URLSearchParams(Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [[key, value]])).toString();
      const changes = (id: number, entry: number, q: { range?: string } = {}) => f.api(`/api/conversations/${id}/review/${entry}/changes?${query(q)}`);
      const diff = (id: number, entry: number, q: { folder?: string; inside?: string; scope?: string; range?: string; path: string }) =>
        f.api(`/api/conversations/${id}/review/${entry}/changes/diff?${query({ folder: "Project", ...q })}`);
      await work({ f, home, project, git, write, repo, request, script, answer, sent, cards, items, settled, changes, diff, until });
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

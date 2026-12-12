import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { useModel, working } from "./fixtures/held-model";

// Decision 0108 (CH-P1–CH-P6): the "Changed N files" button on the Run card and the Changes sheet, on the Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark). The
// Host's own record of commands is driven directly and the real reader runs git in the real sandbox on a real repository; what the Host does is proved in changes.test.ts.
const on = { OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1" };
const mac = process.platform === "darwin" ? test : test.skip;
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const identity = ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];

type Repo = { home: string; project: string; git(...args: string[]): Promise<string>; write(path: string, text: string): Promise<void> };
/** A home folder with a project in it: a repository with a commit, or none, with some files changed since. */
async function homeWith(kind: "changed" | "clean" | "none", changed: (repo: Repo) => Promise<void> = async () => {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-page-")));
  const project = join(home, "Project");
  await mkdir(join(project, "src"), { recursive: true });
  const git = async (...args: string[]) => {
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: project, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  const write = async (path: string, text: string) => { await mkdir(join(project, path, ".."), { recursive: true }); await writeFile(join(project, path), text); };
  const repo: Repo = { home, project, git, write };
  const lines = (name: string) => Array.from({ length: 8 }, (_, index) => `${name} line ${index + 1}`).join("\n") + "\n";
  for (const name of ["a.txt", "b.txt", "c.txt", "src/main.js"]) await write(name, lines(name));
  if (kind !== "none") { await git("init", "-q"); await git("add", "-A"); await git("commit", "-q", "-m", "first"); }
  if (kind === "changed") await changed(repo);
  return repo;
}
const threeChanges = async ({ project, write }: Repo) => {
  await write("a.txt", `${Array.from({ length: 8 }, (_, index) => index === 2 ? "a.txt LINE THREE CHANGED" : `a.txt line ${index + 1}`).join("\n")}\nand one more line\n`);
  await rm(join(project, "c.txt"));
  await write("src/new-file.ts", "export const added = true;\nexport const second = 2;\n");
};
const cleanUp = async (home: string) => { await rm(home, { recursive: true, force: true }); if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); } };

/** A Host with the folder shared, a working chat, and the means to say what commands ran in it (the Host's own record, not a replacement: the reader holds that one). */
async function world(f: Fixture) {
  const model = await useModel(f);
  expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
  const folderPath = (await f.json<{ folders: { id: string; path: string }[] }>("/api/folders")).folders.find(folder => folder.id === "Project")!.path;
  const chat = await working(f, model);
  const log = f.host.commands!;
  const ask = (command = "npm test", purpose = "Run the tests", inside?: string) => log.ask(chat, "request-1", { purpose, folder: "Project", folderId: "Project", folderPath, ...inside ? { inside } : {}, command });
  /** A command that ran and ended, and the request with it. */
  const ran = () => { const handle = ask(); handle.started(); handle.ended({ exitCode: 0, durationMs: 1_200, truncated: false, output: "ok\n" }); log.requestEnded(chat, "request-1"); return handle; };
  return { chat, log, ask, ran, model, folderPath };
}
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
/** Everything in the card and the sheet is inside the screen. */
const fits = (page: Page) => page.evaluate(() => {
  const inside = [...document.querySelectorAll<HTMLElement>("[data-testid=run-card], [data-testid=run-card] *, dialog.changes-sheet[open], dialog.changes-sheet[open] *")]
    .filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5 && !element.closest("pre"));
  return document.documentElement.scrollWidth <= innerWidth && inside.length === 0;
});
const rows = (page: Page) => page.getByTestId("change-row");
const sheetReady = async (page: Page) => { await page.getByTestId("changes-sheet").waitFor({ state: "visible" }); await page.waitForFunction(() => document.querySelector("dialog.changes-sheet")!.getAnimations().length === 0); };

mac("CH-P1 the card says how many files changed once the commands ended in a git folder with changes (the card and the Commands sheet); not for no repository, no change, or the gate off", async () => {
  const changed = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask, ran } = await world(f);
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
      // While a command runs the files it has changed are counted already.
      const first = ask();
      first.started();
      const button = page.getByTestId("run-card-changes");
      await button.waitFor({ state: "visible", timeout: 20_000 });
      expect((await button.innerText()).trim()).toContain("Changed 3 files");
      first.ended({ exitCode: 0, durationMs: 900, truncated: false, output: "" });
      f.host.commands!.requestEnded(chat, "request-1");
      expect((await button.innerText()).trim()).toContain("Changed 3 files");
      await shot(page, "changes-card-en-1280");
      // The Commands sheet has the same button, which closes it and opens the Changes sheet.
      await page.getByTestId("run-card-open").click();
      await page.getByTestId("run-sheet").waitFor({ state: "visible" });
      await page.getByTestId("run-sheet-changes").click();
      await sheetReady(page);
      expect(await page.getByTestId("run-sheet").count()).toBe(0);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await rows(page).count()).toBe(3);
    }, { HOME: changed.home, ...on });
  } finally { await cleanUp(changed.home); }
  for (const [kind, env] of [["none", on], ["clean", on], ["changed", { ...on, OPENOX_RUN_CHANGES: "0" }]] as const) {
    const repo = await homeWith(kind, threeChanges);
    try {
      await fixture(async f => {
        const { chat, ran } = await world(f);
        const asked: string[] = [];
        const page = await open(f, f.mac, 1280, chat);
        page.on("request", request => { if (/\/changes(\/|\?|$)/.test(new URL(request.url()).pathname)) asked.push(request.url()); });
        await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
        ran();
        await page.getByTestId("run-card").waitFor({ state: "visible" });
        await page.getByTestId("run-card-chip").filter({ hasText: "Done" }).waitFor({ timeout: 15_000 });
        await Bun.sleep(1_500);
        expect(await page.getByTestId("run-card-changes").isVisible()).toBe(false);
        // With the gate off the page does not even ask.
        if (env.OPENOX_RUN_CHANGES === "0") expect(asked).toEqual([]);
      }, { HOME: repo.home, ...env });
    } finally { await cleanUp(repo.home); }
  }
}, 240_000);

mac("CH-P2 the Changes sheet lists each file with its word, path and counts, within the screen, at Mac size in English and at phone size in Chinese, dark", async () => {
  const repo = await homeWith("changed", async r => {
    await threeChanges(r);
    await r.write("src/a/very/deep/folder/structure/that/goes/on/and/on/for/a/long/time/with-a-really-long-file-name-that-needs-cutting.test.ts", "one\ntwo\n");
    await r.write("src/another/very/deep/folder/structure/that/goes/on/and/on/for/a/long/time/short.ts", "one\n");
  });
  try {
    await fixture(async f => {
      const { chat, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      const sheet = page.getByTestId("changes-sheet");
      expect(await sheet.locator("h2").first().innerText()).toBe("Changes");
      expect(await page.getByTestId("changes-where").first().innerText()).toBe("Uncommitted changes in Project");
      expect(await rows(page).count()).toBe(5);
      const byName = async (name: string) => rows(page).filter({ has: page.getByTestId("change-path").filter({ hasText: name }) });
      const a = await byName("a.txt");
      expect(await a.getByTestId("change-status").innerText()).toBe("Modified");
      expect(await a.getByTestId("change-counts").innerText()).toBe("+2 −1");
      const gone = await byName("c.txt");
      expect(await gone.getByTestId("change-status").innerText()).toBe("Deleted");
      expect(await gone.getByTestId("change-counts").innerText()).toBe("+0 −8");
      const fresh = await byName("new-file.ts");
      expect(await fresh.getByTestId("change-status").innerText()).toBe("New");
      expect(await fresh.getByTestId("change-counts").count()).toBe(0);
      expect(await fresh.getByTestId("change-path").innerText()).toContain("src/");
      expect(await fits(page)).toBe(true);
      // A long path is cut by the layout: the folders give way first, so a short name is whole; a name too long for the row is cut at its end, inside the row.
      const shape = (name: string) => rows(page).filter({ hasText: name }).evaluate(row => {
        const part = (id: string) => row.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
        const [dir, file] = [part("change-dir"), part("change-name")], edge = row.getBoundingClientRect().right;
        return { dirCut: dir.scrollWidth > dir.clientWidth, nameCut: file.scrollWidth > file.clientWidth, nameInside: file.getBoundingClientRect().right <= edge + 0.5 };
      });
      expect(await shape("short.ts")).toEqual({ dirCut: true, nameCut: false, nameInside: true });
      expect(await shape("with-a-really-long-file-name")).toEqual({ dirCut: true, nameCut: true, nameInside: true });
      await shot(page, "changes-sheet-en-1280");
      await page.getByTestId("changes-close").click();
      await page.getByTestId("changes-sheet").waitFor({ state: "detached" });
    }, { HOME: repo.home, ...on });
    await fixture(async f => {
      const { chat, ran } = await world(f);
      ran();
      const page = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      const button = page.getByTestId("run-card-changes");
      await button.waitFor({ state: "visible", timeout: 20_000 });
      expect((await button.innerText()).trim()).toContain("已更改 5 个文件");
      await button.click();
      await sheetReady(page);
      expect(await page.getByTestId("changes-sheet").locator("h2").first().innerText()).toBe("更改");
      expect(await page.getByTestId("changes-where").first().innerText()).toBe("Project 里尚未提交的更改");
      const statuses = await page.getByTestId("change-status").allInnerTexts();
      expect(statuses.sort()).toEqual(["已修改", "已删除", "新文件", "新文件", "新文件"].sort());
      expect(await fits(page)).toBe(true);
      await shot(page, "changes-sheet-zh-390-dark");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P3 a file's diff: added and removed lines apart by colour and by + and −, long lines scroll inside it, Back returns to the list where it was, Copy copies it", async () => {
  const repo = await homeWith("changed", async ({ write, git }) => {
    // A line that itself begins "--" or "++" is a removal or an addition once git has put its mark in front of it, not a line of the file's header.
    await write("sql.txt", "-- a comment\nselect 1;\n");
    await write("noeol.txt", "one");
    await git("add", "-A");
    await git("commit", "-q", "-m", "second");
    await write("sql.txt", "++ a plus line\nselect 1;\n");
    await write("noeol.txt", "two");
    await write("a.txt", `${Array.from({ length: 8 }, (_, index) => index === 2 ? "a.txt LINE THREE CHANGED" : `a.txt line ${index + 1}`).join("\n")}\n${"a very long added line ".repeat(30)}\n`);
    for (let index = 0; index < 14; index++) await write(`extra/file-${String(index).padStart(2, "0")}.txt`, `file ${index}\n`);
  });
  try {
    for (const [mode, width, options] of [["light", 1280, {}], ["dark", 390, { dark: true, touch: true, language: "zh" as const }]] as const) {
      await fixture(async f => {
        const { chat, ran } = await world(f);
        ran();
        const page = await open(f, width === 1280 ? f.mac : f.phone, width, chat, options);
        await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
        await page.getByTestId("run-card-changes").click();
        await sheetReady(page);
        // Scroll the list, open a file, and come back to the same place.
        const list = page.getByTestId("changes-body");
        await list.evaluate(node => { node.scrollTop = 120; });
        const before = await list.evaluate(node => node.scrollTop);
        expect(before).toBeGreaterThan(0);
        // Clicked in the page, not by a pointer that would scroll the row into view first.
        await rows(page).filter({ hasText: "a.txt" }).first().evaluate(node => (node as HTMLElement).click());
        const diff = page.getByTestId("change-diff");
        await diff.waitFor({ state: "visible" });
        const lines = diff.locator("[data-kind]");
        const kinds = await lines.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.kind));
        expect(kinds).toContain("add");
        expect(kinds).toContain("del");
        expect(kinds).toContain("hunk");
        expect(kinds).toContain("ctx");
        const text = await diff.innerText();
        expect(text).toContain("+a.txt LINE THREE CHANGED");
        expect(text).toContain("-a.txt line 3");
        // The colours differ between added, removed and unchanged lines (not by colour alone: the marks are in the text above).
        const background = (kind: string) => diff.locator(`[data-kind=${kind}]`).first().evaluate(node => getComputedStyle(node).backgroundColor);
        const [add, del, ctx] = [await background("add"), await background("del"), await background("ctx")];
        expect(new Set([add, del, ctx]).size).toBe(3);
        // A long line scrolls inside the diff, and the page does not scroll sideways.
        expect(await diff.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await fits(page)).toBe(true);
        await shot(page, `changes-diff-${mode}-${width}`);
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByTestId("changes-copy").click();
        await page.getByTestId("changes-copy").and(page.locator("[data-copied]")).waitFor();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("+a.txt LINE THREE CHANGED");
        await page.getByTestId("changes-back").click();
        await rows(page).first().waitFor({ state: "visible" });
        expect(await page.getByTestId("changes-body").evaluate(node => node.scrollTop)).toBe(before);
        // A removed line that begins with "--" and an added one that begins with "++" are lines of the change, not of the file's header.
        await rows(page).filter({ hasText: "sql.txt" }).click();
        await diff.filter({ hasText: "a comment" }).waitFor();
        const marked = await diff.locator("[data-kind]").evaluateAll(nodes => nodes.map(node => [(node as HTMLElement).dataset.kind, node.textContent]));
        expect(marked).toContainEqual(["meta", "--- a/sql.txt"]);
        expect(marked).toContainEqual(["meta", "+++ b/sql.txt"]);
        expect(marked).toContainEqual(["del", "--- a comment"]);
        expect(marked).toContainEqual(["add", "+++ a plus line"]);
        await page.getByTestId("changes-back").click();
        // The note git adds for a last line with no newline is not a line of the change.
        await rows(page).filter({ hasText: "noeol.txt" }).click();
        await diff.filter({ hasText: "two" }).waitFor();
        const noeol = await diff.locator("[data-kind]").evaluateAll(nodes => nodes.map(node => [(node as HTMLElement).dataset.kind, node.textContent]));
        expect(noeol).toContainEqual(["meta", "\\ No newline at end of file"]);
        expect(noeol).toContainEqual(["del", "-one"]);
        expect(noeol).toContainEqual(["add", "+two"]);
        await page.getByTestId("changes-back").click();
        // The title is the file's name, with its whole path on hover; the list's own title comes back.
        await rows(page).filter({ hasText: "file-00.txt" }).click();
        await diff.filter({ hasText: "file 0" }).waitFor();
        expect(await page.getByTestId("changes-title").innerText()).toBe("file-00.txt");
        expect(await page.getByTestId("changes-title").getAttribute("title")).toBe("extra/file-00.txt");
        await page.getByTestId("changes-back").click();
        expect(await page.getByTestId("changes-title").innerText()).toBe(mode === "light" ? "Changes" : "更改");
        expect(await page.getByTestId("changes-title").getAttribute("title")).toBe("");
      }, { HOME: repo.home, ...on });
    }
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P4 the states: nothing changed, not a repository, a folder that could not be read with Try again, more files than shown, a cut diff and a binary file", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      // What the Host would say in each state, fed to the page (the Host's own answers are proved in changes.test.ts).
      let answer: unknown = { now: Date.now(), folders: [{ id: "Project", folder: "Project", git: true, files: [], more: 0 }] };
      let diff: unknown = { path: "a.txt", binary: false, cut: false, text: "" };
      let hold: Promise<void> | undefined, failDiff = false;
      await page.route(/\/api\/conversations\/\d+\/changes(\/diff)?(\?|$)/, async route => {
        const isDiff = route.request().url().includes("/diff");
        if (hold && isDiff) await hold;
        if (failDiff && isDiff) { await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Git took too long to read this file" }) }); return; }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(isDiff ? diff : answer) });
      });
      const openSheet = async () => { await page.getByTestId("run-card-changes").evaluate(node => (node as HTMLElement).click()); await sheetReady(page); };
      const close = async () => { await page.getByTestId("changes-close").click(); await page.getByTestId("changes-sheet").waitFor({ state: "detached" }); };
      await openSheet();
      expect(await page.getByTestId("changes-empty").innerText()).toBe("No uncommitted changes");
      await close();
      answer = { now: Date.now(), folders: [{ id: "Project", folder: "Project", git: false, files: [], more: 0 }] };
      await openSheet();
      expect(await page.getByTestId("changes-not-repo").innerText()).toBe("This folder isn't a git repository");
      await close();
      answer = { now: Date.now(), folders: [{ id: "Project", folder: "Project", git: true, files: [], more: 0, error: "timedOut" }] };
      await openSheet();
      expect(await page.getByTestId("changes-error").innerText()).toContain("Couldn't read the changes");
      answer = { now: Date.now(), folders: [{ id: "Project", folder: "Project", git: true, files: [{ path: "a.txt", status: "modified", added: 1, deleted: 1 }, { path: "image.bin", status: "modified", binary: true }, { path: "blob.dat", status: "untracked" }, { path: "vendor/lib/", status: "untracked" }], more: 7 }] };
      await page.getByTestId("changes-retry").click();
      await rows(page).first().waitFor({ state: "visible" });
      // The button that was pressed is gone with the error: the focus goes to the list, not to the page behind.
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("change-row");
      expect(await page.getByTestId("changes-more").innerText()).toBe("and 7 more files");
      expect(await rows(page).filter({ hasText: "image.bin" }).getByTestId("change-counts").count()).toBe(0);
      await shot(page, "changes-states-en-1280");
      diff = { path: "image.bin", binary: true, cut: false, text: "" };
      // The list already says it is binary: the note shows while the diff is still on its way.
      let release = () => {};
      hold = new Promise<void>(resolve => { release = resolve; });
      await rows(page).filter({ hasText: "image.bin" }).click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Binary file, no preview" }).waitFor({ state: "visible", timeout: 3_000 });
      release();
      hold = undefined;
      expect(await page.getByTestId("change-diff").isVisible()).toBe(false);
      expect(await page.getByTestId("changes-copy").isVisible()).toBe(false);
      await page.getByTestId("changes-back").click();
      // A file the list doesn't call binary (an untracked one has no counts) is known to be when the diff says so.
      diff = { path: "blob.dat", binary: true, cut: false, text: "" };
      await rows(page).filter({ hasText: "blob.dat" }).click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Binary file, no preview" }).waitFor({ state: "visible" });
      expect(await page.getByTestId("change-diff").isVisible()).toBe(false);
      await page.getByTestId("changes-back").click();
      // A repository inside the folder is a row with a name (the entry ends with a slash), and there is nothing to preview for it.
      const lib = rows(page).filter({ hasText: "lib/" });
      expect(await lib.getByTestId("change-dir").innerText()).toBe("vendor/");
      expect(await lib.getByTestId("change-name").innerText()).toBe("lib/");
      diff = { path: "vendor/lib/", binary: false, cut: false, text: "" };
      await lib.click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Nothing to preview" }).waitFor({ state: "visible" });
      await shot(page, "changes-nopreview-en-1280");
      expect(await page.getByTestId("changes-title").innerText()).toBe("lib/");
      expect(await page.getByTestId("change-diff").isVisible()).toBe(false);
      expect(await page.getByTestId("changes-copy").isVisible()).toBe(false);
      await page.getByTestId("changes-back").click();
      // A diff the Host could not read says so, as an empty one does not, and Try again reads it.
      failDiff = true;
      await rows(page).filter({ hasText: "a.txt" }).click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Couldn't read this file" }).waitFor({ state: "visible" });
      await shot(page, "changes-diff-error-en-1280");
      expect(await page.getByTestId("change-diff").isVisible()).toBe(false);
      failDiff = false;
      diff = { path: "a.txt", binary: false, cut: true, text: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-old\n+new\n" };
      await page.getByTestId("change-diff-retry").focus();
      await page.keyboard.press("Enter");
      await page.getByTestId("change-diff").filter({ hasText: "+new" }).waitFor();
      expect(await page.getByTestId("change-diff-retry").isVisible()).toBe(false);
      // The button that was pressed is gone with the error: the focus is on Back, not on the page behind.
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("changes-back");
      await page.getByTestId("changes-back").click();
      diff = { path: "a.txt", binary: false, cut: true, text: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-old\n+new\n" };
      await rows(page).filter({ hasText: "a.txt" }).click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Only the first 1,000 lines are shown" }).waitFor({ state: "visible" });
      expect(await page.getByTestId("change-diff").innerText()).toContain("+new");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P5 with the sheet open while a command works, a file the command changes shows in the list within three seconds, and an open diff refreshes where it was", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask } = await world(f);
      const running = ask();
      running.started();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      expect(await rows(page).count()).toBe(3);
      // A person moving through the list by keyboard keeps the place they are at when the list is read again.
      await rows(page).nth(1).focus();
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-path"))).toBe("c.txt");
      const tall = (mark: string) => `${Array.from({ length: 150 }, (_, index) => `B line ${index} ${mark}`).join("\n")}\n`;
      await repo.write("b.txt", tall("first"));
      await page.waitForFunction(() => document.querySelectorAll("[data-testid=change-row]").length === 4, null, { timeout: 4_500 });
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-path"))).toBe("c.txt");
      await rows(page).filter({ hasText: "b.txt" }).click();
      await page.getByTestId("change-diff").filter({ hasText: "B line 149 first" }).waitFor({ state: "visible" });
      // Reading it again leaves the person where they were in it.
      await page.getByTestId("change-diff").evaluate(node => { node.scrollTop = 400; });
      const at = await page.getByTestId("change-diff").evaluate(node => node.scrollTop);
      expect(at).toBeGreaterThan(300);
      await repo.write("b.txt", tall("second"));
      await page.waitForFunction(() => document.querySelector("[data-testid=change-diff]")?.textContent?.includes("B line 149 second"), null, { timeout: 4_500 });
      expect(await page.getByTestId("change-diff").evaluate(node => node.scrollTop)).toBe(at);
      // The end of a command is read once more (the last files it wrote), and then the sheet stops asking: wait until it has been quiet, then see that it stays so.
      running.ended({ exitCode: 0, durationMs: 4_000, truncated: false, output: "" });
      f.host.commands!.requestEnded(chat, "request-1");
      const asked: string[] = [];
      page.on("request", request => { if (/\/changes(\/|\?|$)/.test(new URL(request.url()).pathname)) asked.push(request.url()); });
      const waiting = Date.now();
      let seen = -1, quiet = 0;
      while (quiet < 2_600 && Date.now() - waiting < 20_000) { await Bun.sleep(200); quiet = asked.length === seen ? quiet + 200 : 0; seen = asked.length; }
      asked.length = 0;
      await Bun.sleep(4_500);
      expect(asked).toEqual([]);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P6 the sheet takes the focus and gives it back, Escape closes it, rows are buttons with names, and nothing is unnamed", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      const button = page.getByTestId("run-card-changes");
      await button.waitFor({ state: "visible", timeout: 20_000 });
      await button.focus();
      await page.keyboard.press("Enter");
      await sheetReady(page);
      expect(await page.evaluate(() => document.activeElement?.closest("dialog.changes-sheet") !== null)).toBe(true);
      const names = await rows(page).evaluateAll(nodes => nodes.map(node => [node.tagName, node.getAttribute("aria-label")]));
      expect(names.every(([tag]) => tag === "BUTTON")).toBe(true);
      expect(names.map(([, label]) => label).sort()).toEqual(["a.txt, Modified, 2 added, 1 removed", "c.txt, Deleted, 0 added, 8 removed", "src/new-file.ts, New"].sort());
      expect(await unnamed(page, "[data-testid=changes-sheet]")).toEqual([]);
      await rows(page).first().press("Enter");
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await unnamed(page, "[data-testid=changes-sheet]")).toEqual([]);
      // Back by keyboard puts the focus on the row that was open.
      await page.getByTestId("changes-back").press("Enter");
      await page.getByTestId("change-diff").waitFor({ state: "hidden" });
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-path"))).toBe("a.txt");
      await rows(page).first().press("Enter");
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.getByTestId("changes-sheet").waitFor({ state: "detached" });
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("run-card-changes");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P7 the card reads the changes again when a command is asked for, starts or ends and not as one prints; it counts the files left out of the list and says one file in the singular", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask } = await world(f);
      const page = await open(f, f.mac, 1280, chat);
      const reads = { changes: 0, commands: 0 };
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (/\/changes$/.test(path)) reads.changes++;
        else if (/\/commands$/.test(path)) reads.commands++;
      });
      const first = ask();
      first.started();
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      await Bun.sleep(1_500);
      const settled = { ...reads };
      // What a command prints is told once a second and the page reads the commands for it; the changes are not read again.
      for (let index = 0; index < 8; index++) { first.output(Buffer.from(`line ${index}\n`)); await Bun.sleep(500); }
      expect(reads.commands).toBeGreaterThan(settled.commands);
      expect(reads.changes).toBe(settled.changes);
      first.ended({ exitCode: 0, durationMs: 4_000, truncated: false, output: "" });
      f.host.commands!.requestEnded(chat, "request-1");
      expect(await f.until(async () => reads.changes, count => count > settled.changes)).toBeGreaterThan(settled.changes);
      // The count is what the folders say: the files listed and those left out; one is "1 file".
      let answer: unknown;
      await page.route(/\/api\/conversations\/\d+\/changes(\?|$)/, route => route.fulfill({ contentType: "application/json", body: JSON.stringify(answer) }));
      const file = (path: string) => ({ path, status: "modified", added: 1, deleted: 0 });
      const commandRan = (folders: unknown[]) => {
        answer = { now: Date.now(), folders };
        const next = ask("npm run lint");
        next.started();
        next.ended({ exitCode: 0, durationMs: 100, truncated: false, output: "" });
        f.host.commands!.requestEnded(chat, "request-1");
      };
      const says = async (folders: unknown[], text: string) => {
        commandRan(folders);
        await page.waitForFunction(expected => document.querySelector("[data-testid=run-card-changes]")?.textContent?.trim() === expected, text, { timeout: 10_000 });
      };
      await says([{ id: "Project", folder: "Project", git: true, files: [file("a.txt"), file("b.txt"), file("c.txt")], more: 7 }], "Changed 10 files");
      await says([{ id: "Project", folder: "Project", git: true, files: [file("a.txt")], more: 0 }, { id: "Other", folder: "Other", git: true, files: [], more: 0 }], "Changed 1 file");
      await says([{ id: "Project", folder: "Project", git: true, files: [file("a.txt")], more: 0 }, { id: "Other", folder: "Other", git: true, files: [file("b.txt")], more: 0 }], "Changed 2 files");
      // Nothing left to show: the button goes.
      commandRan([{ id: "Project", folder: "Project", git: true, files: [], more: 0 }]);
      await page.getByTestId("run-card-changes").waitFor({ state: "hidden", timeout: 10_000 });
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P8 leaving the chat closes the sheet; refused by the relay, the card shows no button and does not ask again", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      await page.evaluate(() => { location.hash = "#/main"; });
      await page.getByTestId("changes-sheet").waitFor({ state: "detached" });
      // What the relay says to a phone away from home: not here.
      let asked = 0;
      await page.route(/\/api\/conversations\/\d+\/changes(\?|$)/, route => { asked++; return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "forbidden" }) }); });
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
      await page.getByTestId("run-card").waitFor({ state: "visible" });
      await f.until(async () => asked, count => count > 0);
      expect(asked).toBeGreaterThan(0);
      expect(await page.getByTestId("run-card-changes").isVisible()).toBe(false);
      const settled = asked;
      const next = ask("npm run lint");
      next.started();
      next.ended({ exitCode: 0, durationMs: 100, truncated: false, output: "" });
      f.host.commands!.requestEnded(chat, "request-1");
      await page.getByTestId("run-card-chip").filter({ hasText: "Done" }).waitFor({ timeout: 15_000 });
      await Bun.sleep(2_000);
      expect(asked).toBe(settled);
      expect(await page.getByTestId("run-card-changes").isVisible()).toBe(false);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P9 a diff that arrives after the person has gone back and opened another file does not replace it", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      // The Host answers for a.txt late and for the other file at once.
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route(/\/api\/conversations\/\d+\/changes\/diff\?/, async route => {
        const path = new URL(route.request().url()).searchParams.get("path");
        if (path === "a.txt") await held;
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ path, binary: false, cut: false, text: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old\n+new for ${path}\n` }) });
      });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      await rows(page).filter({ hasText: "a.txt" }).click();
      await page.getByTestId("changes-back").click();
      await rows(page).filter({ hasText: "new-file.ts" }).click();
      await page.getByTestId("change-diff").filter({ hasText: "new for src/new-file.ts" }).waitFor();
      release();
      await Bun.sleep(600);
      expect(await page.getByTestId("changes-title").innerText()).toBe("new-file.ts");
      expect(await page.getByTestId("change-diff").innerText()).toContain("new for src/new-file.ts");
      expect(await page.getByTestId("change-diff").innerText()).not.toContain("new for a.txt");
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByTestId("changes-copy").click();
      await page.getByTestId("changes-copy").and(page.locator("[data-copied]")).waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("new for src/new-file.ts");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P10 the open sheet is read again when the commands change state: a command that starts and ends between two readings has its file listed", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask, ran } = await world(f);
      ran();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      expect(await rows(page).count()).toBe(3);
      // Nothing is running, so the sheet's own timer does not ask; a command that starts and ends writes a file.
      await repo.write("late.txt", "written by a quick command\n");
      const quick = ask("make");
      quick.started();
      quick.ended({ exitCode: 0, durationMs: 100, truncated: false, output: "" });
      f.host.commands!.requestEnded(chat, "request-1");
      await page.waitForFunction(() => document.querySelectorAll("[data-testid=change-row]").length === 4, null, { timeout: 5_000 });
      expect(await rows(page).filter({ hasText: "late.txt" }).count()).toBe(1);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P11 while a command works, a diff that failed to open is read again by the next refresh, and a refresh that arrives after the person has gone to another file changes nothing", async () => {
  const repo = await homeWith("changed", threeChanges);
  try {
    await fixture(async f => {
      const { chat, ask } = await world(f);
      const running = ask();
      running.started();
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      // The Host's answers for a.txt's diff: refused, then given at once, then held until it is let go.
      let mode: "refuse" | "serve" | "hold" = "refuse", held = false, release = () => {};
      const letGo = new Promise<void>(resolve => { release = resolve; });
      await page.route(/\/api\/conversations\/\d+\/changes\/diff\?/, async route => {
        const path = new URL(route.request().url()).searchParams.get("path");
        if (path === "a.txt" && mode === "refuse") { await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Git took too long to read this file" }) }); return; }
        if (path === "a.txt" && mode === "hold") { held = true; await letGo; }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ path, binary: false, cut: false, text: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old\n+new for ${path}\n` }) });
      });
      await page.getByTestId("run-card-changes").click();
      await sheetReady(page);
      await rows(page).filter({ hasText: "a.txt" }).click();
      await page.getByTestId("change-diff-note").filter({ hasText: "Couldn't read this file" }).waitFor({ state: "visible" });
      // The person has tabbed to Try again. The command still works, so the sheet reads again by itself, and now the Host answers: the failure goes and the diff comes.
      await page.getByTestId("change-diff-retry").focus();
      mode = "serve";
      await page.getByTestId("change-diff").filter({ hasText: "new for a.txt" }).waitFor({ state: "visible", timeout: 6_000 });
      expect(await page.getByTestId("change-diff-note").isVisible()).toBe(false);
      expect(await page.getByTestId("change-diff-retry").isVisible()).toBe(false);
      // The button that was focused went with the failure: the focus is on Back, not on the page behind.
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("changes-back");
      // The next refresh's answer for a.txt is held; the person goes back and opens another file; the held answer arrives and changes nothing.
      mode = "hold";
      expect(await f.until(async () => held, value => value)).toBe(true);
      await page.getByTestId("changes-back").click();
      await rows(page).filter({ hasText: "new-file.ts" }).click();
      await page.getByTestId("change-diff").filter({ hasText: "new for src/new-file.ts" }).waitFor();
      release();
      await Bun.sleep(600);
      expect(await page.getByTestId("changes-title").innerText()).toBe("new-file.ts");
      expect(await page.getByTestId("change-diff").innerText()).toContain("new for src/new-file.ts");
      expect(await page.getByTestId("change-diff").innerText()).not.toContain("new for a.txt");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

// Decision 0111 (CH-P12 to CH-P15, OPENOX_CHANGES_COMMITTED): the sheet follows the repository the commands ran in and shows what the request committed. The Host's record of commands is driven directly,
// the baseline is read by the Host's own reader, and the agent's work is done in a real repository; what the Host answers is proved in changes-committed.test.ts.
const onCommitted = { ...on, OPENOX_CHANGES_COMMITTED: "1" };
/** A home folder whose project holds a repository in a subfolder, `clock`, with one commit that has only a readme; the share's own folder is not a repository. */
async function homeWithClock() {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-changes-page-")));
  const clock = join(home, "Project/clock");
  await mkdir(clock, { recursive: true });
  const git = async (...args: string[]) => {
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: clock, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  const write = async (path: string, text: string) => { await mkdir(join(clock, path, ".."), { recursive: true }); await writeFile(join(clock, path), text); };
  await git("init", "-q");
  await write("readme.md", "A time clock.\n");
  await git("add", "-A");
  await git("commit", "-q", "-m", "first");
  return { home, clock, git, write };
}
/** The agent's work in the project, after the request's first command began there: a branch of its own, two commits, and one more edit that is not committed (unless `leaveClean`). */
async function clockWork(repo: Awaited<ReturnType<typeof homeWithClock>>, leaveClean = false) {
  await repo.git("checkout", "-q", "-b", "ox/clock");
  await repo.write("clock.js", "line one\nline two\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Add the clock");
  await repo.write("test.js", "check one\nsay PASS\nexit\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Add the test");
  if (!leaveClean) await repo.write("clock.js", "line one\nline two\nline three\n");
}
/** The request begins with a command in the project (the baseline is read as that command starts), and ends after the agent's work. */
async function clockRequest(f: Fixture, repo: Awaited<ReturnType<typeof homeWithClock>>, leaveClean = false) {
  const { chat, ask, log, folderPath } = await world(f);
  const handle = ask("node test.js", "Run the test", "clock");
  await f.host.folderChanges!.mark(chat, "request-1", { id: "Project", place: folderPath, cwd: "clock" });
  handle.started();
  await clockWork(repo, leaveClean);
  handle.ended({ exitCode: 0, durationMs: 900, truncated: false, output: "PASS\n" });
  log.requestEnded(chat, "request-1");
  return chat;
}
const inScope = (page: Page, scope: "committed" | "uncommitted") => page.locator(`[data-testid=change-row][data-scope=${scope}]`);
const openChanges = async (page: Page) => { await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 }); await page.getByTestId("run-card-changes").evaluate(node => (node as HTMLElement).click()); await sheetReady(page); };

mac("CH-P12 the sheet for a project in a subfolder that the agent committed: its path, the branch, the commits, the committed files and what is not committed; Mac 1280 in English (light) and phone 390 in Chinese (dark)", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const chat = await clockRequest(f, repo);
      const page = await open(f, f.mac, 1280, chat);
      // The card counts each file once: clock.js is in both groups, test.js is committed.
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      expect((await page.getByTestId("run-card-changes").innerText()).trim()).toContain("Changed 2 files");
      await openChanges(page);
      expect(await page.getByTestId("changes-repo").innerText()).toBe("Project/clock");
      expect(await page.getByTestId("changes-branch").innerText()).toBe("On ox/clock");
      expect(await page.getByTestId("changes-committed-title").innerText()).toBe("Committed · 2 commits");
      const commits = page.getByTestId("change-commit");
      expect(await commits.count()).toBe(2);
      expect(await commits.nth(0).getByTestId("change-commit-subject").innerText()).toBe("Add the test");
      expect(await commits.nth(1).getByTestId("change-commit-subject").innerText()).toBe("Add the clock");
      expect(await commits.nth(0).getByTestId("change-commit-hash").innerText()).toMatch(/^[0-9a-f]{7,}$/);
      expect(await inScope(page, "committed").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.path))).toEqual(["clock.js", "test.js"]);
      expect(await inScope(page, "committed").first().getByTestId("change-status").innerText()).toBe("Added");
      expect(await page.getByTestId("changes-uncommitted-title").innerText()).toBe("Not committed");
      expect(await inScope(page, "uncommitted").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.path))).toEqual(["clock.js"]);
      expect(await inScope(page, "uncommitted").first().getByTestId("change-status").innerText()).toBe("Modified");
      expect(await fits(page)).toBe(true);
      await shot(page, "changes-committed-en-1280");
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await openChanges(phone);
      expect(await phone.getByTestId("changes-repo").innerText()).toBe("Project/clock");
      expect(await phone.getByTestId("changes-branch").innerText()).toBe("当前分支：ox/clock");
      expect(await phone.getByTestId("changes-committed-title").innerText()).toBe("已提交 · 2 个提交");
      expect(await phone.getByTestId("changes-uncommitted-title").innerText()).toBe("未提交");
      expect(await inScope(phone, "committed").count()).toBe(2);
      expect(await fits(phone)).toBe(true);
      await shot(phone, "changes-committed-zh-390");
    }, { HOME: repo.home, ...onCommitted });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P13 the card's button for a run that committed everything, and without the gate", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const chat = await clockRequest(f, repo, true);
      const page = await open(f, f.mac, 1280, chat);
      // Nothing is uncommitted, and the button is there all the same: what the run made is committed.
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      expect((await page.getByTestId("run-card-changes").innerText()).trim()).toContain("Changed 2 files");
      await openChanges(page);
      await page.getByTestId("changes-committed-title").waitFor();
      expect(await inScope(page, "committed").count()).toBe(2);
      expect(await inScope(page, "uncommitted").count()).toBe(0);
      expect(await page.getByTestId("changes-empty").innerText()).toBe("No uncommitted changes");
    }, { HOME: repo.home, ...onCommitted });
  } finally { await cleanUp(repo.home); }
  // Without the gate the share's own folder is read, which is not a repository: no button, as before.
  const plain = await homeWithClock();
  try {
    await fixture(async f => {
      const chat = await clockRequest(f, plain);
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
      await Bun.sleep(1_500);
      expect(await page.getByTestId("run-card-changes").isVisible()).toBe(false);
    }, { HOME: plain.home, ...on });
  } finally { await cleanUp(plain.home); }
}, 240_000);

mac("CH-P14 a file's diff is the one of its group, Back returns to the same row, and Copy is there", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const chat = await clockRequest(f, repo);
      const page = await open(f, f.mac, 1280, chat);
      await openChanges(page);
      // The same file in both groups: each row opens its own diff.
      await inScope(page, "committed").filter({ hasText: "clock.js" }).click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await page.getByTestId("change-diff").innerText()).toContain("+line two");
      expect(await page.getByTestId("change-diff").innerText()).not.toContain("line three");
      expect(await page.getByTestId("changes-copy").isVisible()).toBe(true);
      await shot(page, "changes-committed-diff-en-1280");
      await page.getByTestId("changes-back").click();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.scope)).toBe("committed");
      await inScope(page, "uncommitted").filter({ hasText: "clock.js" }).click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await page.getByTestId("change-diff").innerText()).toContain("+line three");
      expect(await page.getByTestId("change-diff").innerText()).not.toContain("+line one");
      await page.getByTestId("changes-back").click();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.scope)).toBe("uncommitted");
      // A file only the commits have.
      await inScope(page, "committed").filter({ hasText: "test.js" }).click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await page.getByTestId("change-diff").innerText()).toContain("+say PASS");
      // While a command works the sheet reads again every two seconds, and a file that only the commits have stays open (it is looked for among the committed files).
      const folderPath = (await f.json<{ folders: { id: string; path: string }[] }>("/api/folders")).folders.find(folder => folder.id === "Project")!.path;
      const again = f.host.commands!.ask(chat, "request-1", { purpose: "Run it again", folder: "Project", folderId: "Project", folderPath, inside: "clock", command: "node test.js" });
      again.started();
      await Bun.sleep(4_500);
      expect(await page.getByTestId("changes-title").innerText()).toBe("test.js");
      expect(await page.getByTestId("change-diff").isVisible()).toBe(true);
      again.ended({ exitCode: 0, durationMs: 100, truncated: false, output: "PASS\n" });
    }, { HOME: repo.home, ...onCommitted });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("CH-P15 the states: detached, more commits than shown, history rewritten (no commits, files that differ), a committed group that could not be read, and a folder that is not a repository", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const chat = await clockRequest(f, repo);
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("run-card-changes").waitFor({ state: "visible", timeout: 20_000 });
      const file = (path: string, status = "added") => ({ path, status, added: 1, deleted: 0 });
      const entry = (extra: object) => ({ id: "Project", folder: "Project", inside: "clock", git: true, branch: "ox/clock", files: [], more: 0, ...extra });
      let answer: unknown = { now: Date.now(), folders: [] };
      await page.route(/\/api\/conversations\/\d+\/changes(\?|$)/, route => route.fulfill({ contentType: "application/json", body: JSON.stringify(answer) }));
      const openSheet = async () => { await page.getByTestId("run-card-changes").evaluate(node => (node as HTMLElement).click()); await sheetReady(page); };
      const close = async () => { await page.getByTestId("changes-close").click(); await page.getByTestId("changes-sheet").waitFor({ state: "detached" }); };
      // Detached, and more commits than the sheet lists.
      answer = { now: Date.now(), folders: [entry({ branch: null, committed: { commits: [{ hash: "abc1234", subject: "Only commit shown" }], moreCommits: 5, files: [file("a.js")], more: 0 } })] };
      await openSheet();
      expect(await page.getByTestId("changes-branch").innerText()).toBe("Not on a branch");
      expect(await page.getByTestId("changes-committed-title").innerText()).toBe("Committed · 6 commits");
      expect(await page.getByTestId("changes-more-commits").innerText()).toBe("and 5 more commits");
      await close();
      // History rewritten: HEAD behind where the request began, so no commits but files that differ now.
      answer = { now: Date.now(), folders: [entry({ committed: { commits: [], moreCommits: 0, files: [file("b.js", "deleted")], more: 0 } })] };
      await openSheet();
      expect(await page.getByTestId("changes-committed-title").innerText()).toBe("Committed");
      expect(await page.getByTestId("change-commit").count()).toBe(0);
      expect(await inScope(page, "committed").count()).toBe(1);
      await close();
      // The committed group could not be read: it says so and offers Try again, which reads again.
      answer = { now: Date.now(), folders: [entry({ files: [file("c.js", "modified")], committed: { commits: [], moreCommits: 0, files: [], more: 0, error: "failed" } })] };
      await openSheet();
      expect(await page.getByTestId("changes-committed-error").innerText()).toContain("Couldn't read the changes");
      expect(await inScope(page, "uncommitted").count()).toBe(1);
      // Try again when it still fails leaves the focus on that button, for the next press.
      const reread = page.waitForResponse(/\/api\/conversations\/\d+\/changes(\?|$)/);
      await page.getByTestId("changes-committed-retry").click();
      await reread;
      await Bun.sleep(300);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("changes-committed-retry");
      answer = { now: Date.now(), folders: [entry({ committed: { commits: [{ hash: "abc1234", subject: "Now it reads" }], moreCommits: 0, files: [file("a.js")], more: 0 } })] };
      await page.getByTestId("changes-committed-retry").click();
      await page.getByTestId("change-commit").waitFor({ state: "visible" });
      await close();
      // A repository the Host would not read (a worktree, a link): named, and not a repository.
      answer = { now: Date.now(), folders: [{ id: "Project", folder: "Project", inside: "wt", git: false, files: [], more: 0 }] };
      await openSheet();
      expect(await page.getByTestId("changes-repo").innerText()).toBe("Project/wt");
      expect(await page.getByTestId("changes-not-repo").innerText()).toBe("This folder isn't a git repository");
    }, { HOME: repo.home, ...onCommitted });
  } finally { await cleanUp(repo.home); }
}, 240_000);

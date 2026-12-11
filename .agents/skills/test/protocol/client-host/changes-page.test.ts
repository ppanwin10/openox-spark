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
  const ask = (command = "npm test", purpose = "Run the tests") => log.ask(chat, "request-1", { purpose, folder: "Project", folderId: "Project", folderPath, command });
  /** A command that ran and ended, and the request with it. */
  const ran = () => { const handle = ask(); handle.started(); handle.ended({ exitCode: 0, durationMs: 1_200, truncated: false, output: "ok\n" }); log.requestEnded(chat, "request-1"); return handle; };
  return { chat, log, ask, ran, model };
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

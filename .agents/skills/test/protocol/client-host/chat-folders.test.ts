import { expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { callTool, newChat, textOf, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, noSideScroll, shot, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const folder = "~/Documents/Trail notes";
const action = "ox.settings.requestFolder";
const task = "Read the route in ~/Documents/Trail notes on this computer.";
type ToolRequest = Model["requests"][number] & { tools?: { function: { name: string } }[] };

async function project(work: (f: Fixture, path: string, marker: string) => Promise<void>, browser = false, enabled = true, report = false, flags = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "chat-folders-")));
  const home = join(root, "Home"), path = join(home, "Documents/Trail notes"), data = join(home, "Library/Test host");
  const marker = crypto.randomUUID();
  try {
    await mkdir(path, { recursive: true });
    await mkdir(data, { recursive: true });
    if (report) await mkdir(join(home, "Library/Application Support/Publisher"), { recursive: true, mode: 0o700 });
    await mkdir(join(home, ".private"));
    await writeFile(join(path, "route.txt"), marker);
    await writeFile(join(path, ".hidden"), "Hidden");
    await writeFile(join(home, "other.txt"), "Other");
    await symlink(join(home, "other.txt"), join(path, "other.txt"));
    await symlink(path, join(home, "Shortcut"));
    await fixture(async f => {
      expect(f.host.paths.data.startsWith(data + "/")).toBeTrue();
      await work(f, path, marker);
    }, { HOME: home, TMPDIR: data, OPENOX_FOLDER_ACCESS: "1", OPENOX_CHAT_SETTINGS: "1",
      OPENOX_CHAT_FOLDER_ACCESS: enabled ? "1" : "0", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1",
      OPENOX_PORTABLE_SPACE: "", OPENOX_CHAT_LINK_REPORT: report ? join(home, "Library/Application Support/Publisher/link.status") : "",
      ...report ? { OPENOX_NATIVE_APPS: "1", OPENOX_SAFE_SPACE: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_KEPT_PAGES: "1" } : {}, ...flags },
    { browser, name: "project-access" });
  } finally { await rm(root, { recursive: true, force: true }); }
}

function request(model: Model, target = folder, checkWrite = false) {
  const results: string[] = [];
  let offered = false, called = false;
  model.plan = (input: ToolRequest) => {
    const names = input.tools?.map(entry => entry.function.name) ?? [];
    if (names.length === 1 && names.includes("ox_evidence_route")) return callTool("ox_evidence_route", { kind: "direct", language: "en" });
    if (!called) {
      offered = names.includes("ox_settings_requestFolder");
      if (!offered) return completions("No folder tool.");
      called = true;
      return callTool("ox_settings_requestFolder", { purpose: "Check the route", path: target });
    }
    const result = textOf(input.messages.at(-1)?.content);
    results.push(result);
    const mount = result.match(/mounts\/[a-zA-Z0-9-]+/)?.[0];
    if (results.length === 1 && mount) return callTool("execute", { purpose: "Read the approved file", source: `
      const path = ${JSON.stringify("/" + mount)};
      const items = await ox.fs.list({ purpose: "Find the route", path });
      const note = await ox.fs.read({ purpose: "Read the route", path: path + "/route.txt" });
      const saved = ${checkWrite ? `await ox.fs.write({ purpose: "Check read-only", path: path + "/route.txt", content: "Changed" }).then(() => true, () => false)` : "null"};
      return { route: note.text, names: items.items.map(item => item.name), saved };` });
    return completions(result.includes("route.txt") ? "Checked the original." : "No read.");
  };
  return { results, offered: () => offered };
}

async function begin(f: Fixture, id: number) {
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: task });
  const state = await f.until(() => view(f, id), item => !!item.pendingPrompt || !item.busy);
  expect(state.pendingPrompt || !state.busy).toBeTruthy();
  return state.pendingPrompt;
}

async function finish(f: Fixture, id: number) {
  const state = await f.until(() => view(f, id), item => !item.busy);
  expect(state.pendingPrompt).toBeUndefined();
  expect(state.busy).toBeFalse();
  return state;
}

const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

async function rotateQuestion(phone: Page, name: string) {
  const portrait = phone.viewportSize()!;
  await phone.emulateMedia({ reducedMotion: "reduce" });
  const clear = () => {
    const card = document.querySelector('[data-testid="pending-approval"]');
    if (!card) return false;
    const box = card.getBoundingClientRect(), presence = document.querySelector(".app-presence")!.getBoundingClientRect();
    const composer = document.querySelector(".composer")!.getBoundingClientRect();
    return box.top >= presence.bottom && box.bottom <= composer.top && card.scrollWidth <= card.clientWidth &&
      [...card.querySelectorAll(".request-options button")].every(button => {
        const r = button.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
  };
  await phone.waitForFunction(clear, null, { timeout: 5_000 });
  await phone.evaluate(() => document.documentElement.style.setProperty("--safe-bottom", "21px"));
  await phone.setViewportSize({ width: 812, height: 375 });
  await phone.waitForFunction(() => innerWidth === 812 && innerHeight === 375);
  await phone.waitForFunction(clear, null, { timeout: 5_000 });
  await shot(phone, `nac-${name}-landscape`);
  expect(await phone.getByTestId("send").isVisible()).toBeTrue();
  expect(await phone.getByTestId("app-tabbar").isVisible()).toBeTrue();
  await phone.setViewportSize(portrait);
  await phone.evaluate(() => document.documentElement.style.removeProperty("--safe-bottom"));
  await phone.waitForFunction(clear, null, { timeout: 5_000 });
}

async function published(f: Fixture) {
  const page = `<title>Trail</title>${crypto.randomUUID()}`, entryPath = "artifacts/trail.html";
  await f.host.profile.writeFile(entryPath, page);
  const { space } = await f.json<{ space: { id: string; fileId: string } }>("/api/spaces", "POST",
    { name: "Trail", entryPath }, { "idempotency-key": crypto.randomUUID() });
  process.env.OPENOX_PORTABLE_SPACE = `${hash(space.id)}.${hash(space.fileId)}`;
  const path = join(f.host.profile.content, entryPath), info = await lstat(path, { bigint: true });
  const original = hash(`${path}\0${info.dev}:${info.ino}:${hash(page)}`);
  const report = process.env.OPENOX_CHAT_LINK_REPORT!;
  const save = (status: string, checked = Date.now(), proof = original) =>
    writeFile(report, JSON.stringify({ version: 1, checked, original: proof, status }), { mode: 0o600 });
  return { space, page, entryPath, report, original, save };
}

async function checkLink(f: Fixture, model: Model, option: "approve" | "deny" | "temporary" | "unlisted" | "phone" = "approve") {
  const id = option === "temporary" ? (await f.json("/api/conversations", "POST", { temporary: true })).id : await newChat(f);
  let step = 0, result = "";
  model.plan = input => {
    if (!step++) return callTool("execute", { purpose: "Check the existing update",
      source: `const list = await ox.space.list({purpose:"核对现有空间",q:"${option === "unlisted" ? "Other" : "Trail"}",limit:5,sort:"name"});
        return {publication:list.publication ?? null};` });
    result = textOf(input.messages.at(-1)?.content);
    return completions(result.includes("needs_viewer") ? "新版需要兼容的查看器，已保留上次可用的版本。" : "Checked.");
  };
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "帮我检查现有空间的自动更新。" });
  const waiting = await f.until(() => view(f, id), state => !!state.pendingPrompt || !state.busy);
  expect(waiting.pendingPrompt?.id).toBeString();
  expect(waiting.pendingPrompt.prompt).not.toContain("~/");
  if (option === "phone") {
    const phone = await f.open(f.phone, 390, { hash: `#/c/${id}`, touch: true, language: "zh", dark: true });
    const desktop = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    try {
      const card = phone.getByTestId("pending-approval");
      await card.waitFor();
      expect(await card.innerText()).toContain("查看空间及更新状态");
      expect(await card.innerText()).toContain("不会共享项目文件夹或文件内容");
      expect(await desktop.getByTestId("pending-approval").innerText()).toContain("last update check");
      expect(await card.locator(".request-options button").evaluateAll(buttons =>
        buttons.length === 4 && buttons.every(button => button.getBoundingClientRect().height >= 44))).toBeTrue();
      for (const page of [phone, desktop]) {
        const zh = page === phone, pending = page.getByTestId("pending-approval");
        expect(await pending.getByTestId("space-read-filter").innerText({ timeout: 2_000 })).toContain("Trail");
        expect(await pending.getByTestId("approval-approve").innerText()).toBe(zh ? "批准这一次" : "Approve once");
        expect(await pending.getByTestId("approval-always-approve").innerText()).toBe(zh ? "始终允许查看空间列表" : "Always allow listing Spaces");
        const info = pending.getByRole("button", { name: zh ? "查看请求详情" : "View request details" });
        const box = await info.boundingBox();
        expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
        if (zh) await info.tap();
        else { await info.focus(); await info.press("Enter"); }
        const details = page.getByRole("dialog", { name: zh ? "请求详情" : "Request details" });
        await details.waitFor({ timeout: 3_000 });
        expect(await details.locator("dt").allTextContents()).toEqual(zh ? ["搜索条件", "排序方式", "每页上限"] : ["Search filter", "Sort by", "Results per page"]);
        expect(await details.locator("dd").allTextContents()).toEqual(["Trail", zh ? "按名称排序" : "Name A-Z", "5"]);
        await shot(page, `nac-space-details-${zh ? "zh" : "en"}`);
        if (zh) await details.getByTestId("dialog-confirm").tap();
        else await page.keyboard.press("Escape");
        await details.waitFor({ state: "detached" });
        if (!zh) expect(await info.evaluate(node => node === document.activeElement)).toBeTrue();
        expect((await view(f, id)).pendingPrompt?.id).toBe(waiting.pendingPrompt.id);
        expect(step).toBe(1);
      }
      await rotateQuestion(phone, "publication");
      await shot(phone, "nac-publication-permission");
      expect(await phone.getByTestId("chat-open-settings").count()).toBe(0);
      const [reply] = await Promise.all([phone.waitForResponse(r => r.url().endsWith(`/api/conversations/${id}/respond`)),
        phone.getByTestId("approval-approve").tap()]);
      expect(reply.status()).toBe(200);
      const final = await finish(f, id);
      expect(final.blocks.filter((b: { kind: { type: string } }) => b.kind.type === "userText")).toHaveLength(1);
      expect(result).toContain("needs_viewer");
      for (const page of [phone, desktop]) await page.getByText("新版需要兼容的查看器，已保留上次可用的版本。", { exact: true }).waitFor({ timeout: 5_000 });
      expect(await phone.getByTestId("resolved-approval").innerText()).toContain("查看空间及更新状态");
      expect(await desktop.getByTestId("resolved-approval").innerText()).toContain("Check Spaces and updates");
      await shot(phone, "nac-publication-held");
    } finally { await phone.context().close(); await desktop.context().close(); }
  } else {
    await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: waiting.pendingPrompt.id, answer: option === "deny" ? "Deny" : "Approve" });
    await finish(f, id);
  }
  expect(step).toBe(2);
  return result;
}

test("NAC-14: approval checks the publisher in the original conversation without asking for project access, including rotation (NAC-14c)", async () => {
  await project(async f => {
    const model = await useModel(f), link = await published(f);
    const checked = Date.now();
    await link.save("needs_viewer", checked);
    const observed = await checkLink(f, model, "phone");
    expect(observed).toContain(link.space.id);
    expect(observed).toContain(new Date(checked).toISOString());
    expect(observed).toContain("needs_viewer");
    await link.save("matched");
    expect(await checkLink(f, model)).toContain("matched");
    const sent = JSON.stringify(model.requests);
    expect(sent).toContain("ox.space.list");
    for (const privateItem of [link.report, link.original, link.page, process.env.OPENOX_PORTABLE_SPACE!]) expect(sent).not.toContain(privateItem);
    expect(await f.json("/api/folders")).toEqual({ folders: [], home: "~" });
    expect((await f.host.profile.approvalHistory.list()).map(r => r.action)).toEqual(["ox.space.list", "ox.space.list"]);
    expect((await f.json(`/api/spaces/${link.space.id}`)).publication).toBeUndefined();
    expect(f.opened).toEqual([]);
  }, true, true, true);
}, 60_000);

test("NAC-15/16: stale, replaced and unrelated publications never authorize a claim of freshness", async () => {
  await project(async f => {
    const model = await useModel(f), link = await published(f);
    const unknown = async () => {
      const value = await checkLink(f, model);
      expect(value).toContain("unverified");
      expect(value).not.toContain("checkedAt");
      expect(value).not.toContain(link.report);
    };
    await unknown();
    await link.save("matched", Date.now() - 240_000);
    await unknown();
    await link.save("matched", Date.now() + 240_000);
    await unknown();
    await link.save("matched", Date.now(), hash("different"));
    await unknown();
    await writeFile(link.report, "invalid");
    await unknown();
    await writeFile(link.report, " ".repeat(1025));
    await unknown();
    await link.save("matched");
    await rename(link.report, link.report + ".other");
    await symlink(link.report + ".other", link.report);
    await unknown();
    await rm(link.report);
    await link.save("matched");
    delete process.env.OPENOX_CHAT_LINK_REPORT;
    try { expect(await checkLink(f, model)).not.toContain(link.space.id); }
    finally { process.env.OPENOX_CHAT_LINK_REPORT = link.report; }
    for (const mode of ["deny", "temporary", "unlisted"] as const) {
      const result = await checkLink(f, model, mode);
      expect(result).not.toContain("matched");
      expect(result).not.toContain(link.space.id);
    }
    await f.host.profile.writeFile(link.entryPath, "<title>Other</title>");
    await unknown();
    await f.json("/api/spaces", "POST", { name: "Another", entryPath: link.entryPath }, { "idempotency-key": crypto.randomUUID() });
    expect(await checkLink(f, model)).not.toContain(link.space.id);
    expect((await f.json("/api/folders")).folders).toEqual([]);
  }, false, true, true);
}, 75_000);

test("NAC-17–19: one direct Space check per decision, with the original metadata permission", async () => {
  await project(async f => {
    const model = await useModel(f);
    let offered = false, result = "";
    model.plan = (input: ToolRequest) => {
      offered = !!input.tools?.some(tool => tool.function.name === "ox_space_list");
      if (input.messages.at(-1)?.role === "user") return offered
        ? callTool("ox_space_list", { purpose: "Check this update", q: "Trail" })
        : completions("No direct check.");
      result = textOf(input.messages.at(-1)?.content);
      return completions(result.includes("needs_viewer") ? "Previous page retained." : "Not checked.");
    };
    const id = await newChat(f), path = `/api/conversations/${id}`;
    const ask = () => f.json(path + "/messages", "POST", { text: "Check Trail for updates." });
    await ask();
    await finish(f, id);
    expect(offered).toBeFalse();
    const link = await published(f);
    await f.restart();
    const checked = Date.now();
    await link.save("needs_viewer", checked);
    const permissions = await f.json("/api/permissions");
    for (const answer of ["Approve", "Deny"]) {
      result = "";
      await ask();
      const waiting = await f.until(() => view(f, id), state => !!state.pendingPrompt || !state.busy);
      expect(offered).toBeTrue();
      expect(waiting.pendingPrompt.prompt).toContain("Check Spaces and updates");
      expect(waiting.pendingPrompt.options).toEqual(["Approve", "Approve for this task", "Always approve", "Deny"]);
      await f.json(path + "/respond", "POST", { promptId: waiting.pendingPrompt.id, answer });
      await finish(f, id);
      if (answer === "Approve") {
        expect(JSON.parse(result).publication).toEqual({ id: link.space.id, status: "needs_viewer", checkedAt: new Date(checked).toISOString() });
      } else {
        expect(result).not.toBe("");
        expect(result).not.toContain(link.space.id);
        expect(result).not.toContain("needs_viewer");
      }
    }
    expect(await f.json("/api/permissions")).toEqual(permissions);
    expect((await f.host.profile.approvalHistory.list()).map(row => row.action)).toEqual(["ox.space.list", "ox.space.list"]);
    const page = await f.open(f.phone, 390, { hash: `#/c/${id}`, touch: true });
    try {
      await page.getByText("Not checked.", { exact: true }).waitFor();
      expect(await page.getByTestId("activity-toggle").allInnerTexts()).toEqual(["Activity · 1 step", "Activity · 1 step"]);
      expect(await page.getByTestId("resolved-approval").count()).toBe(2);
      await page.getByTestId("activity-toggle").last().tap();
      expect(await page.getByTestId("activity-step").locator(".step-name").allInnerTexts()).toEqual(["ox_space_list"]);
      await shot(page, "nac-direct-activity");
    } finally { await page.context().close(); }
    process.env.OPENOX_CHAT_LINK_REPORT = "";
    await f.restart();
    await ask();
    await finish(f, id);
    expect(offered).toBeFalse();
    const sent = JSON.stringify(model.requests);
    for (const item of [link.report, link.original, link.page]) expect(sent).not.toContain(item);
    expect((await f.json("/api/folders")).folders).toEqual([]);
    expect(f.opened).toEqual([]);
  }, true, true, true);
}, 60_000);

test("NAC-20–22: inspecting an unfiltered or continued Space search never answers it", async () => {
  await project(async f => {
    const model = await useModel(f);
    await published(f);
    await f.host.profile.writeFile("artifacts/other.html", "<title>River</title>");
    await f.json("/api/spaces", "POST", { name: "River", entryPath: "artifacts/other.html" }, { "idempotency-key": crypto.randomUUID() });
    await f.restart();
    const chat = await newChat(f), path = `/api/conversations/${chat}`;
    let args: { limit?: number; cursor?: string; q?: string } = { limit: 1 }, result = "";
    model.plan = input => {
      if (input.messages.at(-1)?.role === "user") return callTool("ox_space_list", { purpose: "Look for a Space", ...args });
      result = textOf(input.messages.at(-1)?.content);
      return completions("Done.");
    };
    const ask = async () => {
      await f.json(path + "/messages", "POST", { text: "Check my Spaces." });
      const state = await f.until(() => view(f, chat), item => !!item.pendingPrompt || !item.busy);
      expect(state.pendingPrompt?.id).toBeString();
      return state.pendingPrompt.id;
    };
    const original = await ask();
    const page = await f.open(f.phone, 375, { touch: true, hash: `#/c/${chat}` });
    page.setDefaultTimeout(5_000);
    const card = page.getByTestId("pending-approval"), filter = card.getByTestId("space-read-filter");
    try {
      expect(await filter.innerText()).toContain("All spaces");
      const approve = async (promptId: string) => {
        await f.json(path + "/respond", "POST", { promptId, answer: "Approve" });
        await finish(f, chat);
        await card.waitFor({ state: "detached" });
      };
      await approve(original);
      const cursor = JSON.parse(result).nextCursor;
      expect(cursor).toBeString();
      args = { limit: 1, cursor };
      const next = await ask();
      await card.getByTestId("approval-details").tap();
      const sheet = page.getByTestId("arguments-dialog");
      expect(await sheet.locator("dd").last().textContent()).toBe(cursor);
      expect(await sheet.evaluate(node => node.scrollWidth <= node.clientWidth)).toBeTrue();
      await sheet.getByTestId("dialog-confirm").tap();
      expect((await view(f, chat)).pendingPrompt.id).toBe(next);
      await approve(next);
      const q = `A <b>海</b> ${"W".repeat(185)}`;
      args = { q };
      const last = await ask();
      expect(await filter.textContent()).toContain(q);
      expect(await filter.locator("b").count()).toBe(0);
      expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBeTrue();
      await page.waitForFunction(() => document.querySelector('[data-testid="space-read-filter"]')!.getBoundingClientRect().top >=
        document.querySelector(".app-presence")!.getBoundingClientRect().bottom);
      await shot(page, "nac-space-long-filter");
      expect((await view(f, chat)).pendingPrompt.id).toBe(last);
      await card.getByTestId("approval-deny").tap();
      await finish(f, chat);
      expect(result).not.toContain("publication");
      expect((await f.host.profile.approvalHistory.list()).map(row => row.decision).sort()).toEqual(["approved", "approved", "denied"]);
      args = {};
      await ask();
      expect(await filter.innerText()).toContain("All spaces");
      expect(await card.getByTestId("approval-details").count()).toBe(0);
      await card.getByTestId("approval-approve-for-this-task").tap();
      await finish(f, chat);
      await card.waitFor({ state: "detached" });
      args = { q: "Trail" };
      await ask();
      await card.getByRole("button", { name: "Always allow listing Spaces" }).tap();
      await finish(f, chat);
      args = { q: "River" };
      await f.json(path + "/messages", "POST", { text: "Check River." });
      await finish(f, chat);
      expect(JSON.parse(result).spaces.map((space: { name: string }) => space.name)).toEqual(["River"]);
      const history = await f.host.profile.approvalHistory.list();
      expect(history.some(row => row.action === "ox.space.list" && row.decision === "alwaysApproved" && row.scope === "action")).toBeTrue();
      expect(history.some(row => row.action === "ox.space.list" && row.decision === "approved" && row.scope === "task")).toBeTrue();
      expect((await f.json("/api/folders")).folders).toEqual([]);
    } finally { await page.context().close(); }
  }, true, true, true);
}, 60_000);

const folderHandoff = { purpose: "Check the project", section: "folders" };
const settingsLinks = (blocks: { kind: { items?: { followThrough?: { kind: string; section?: string } }[] } }[]) =>
  blocks.flatMap(block => block.kind.items ?? []).filter(item => item.followThrough?.kind === "settings").map(item => item.followThrough?.section);

test("NAC-23/24: recover a misplaced Folders handoff and continue the original read", async () => {
  await project(async (f, path, marker) => {
    const model = await useModel(f);
    for (const shared of [false, true]) {
      if (shared) await f.json("/api/folders", "POST", { path: folder, access: "readOnly" });
      const before = await f.json("/api/folders"), id = await newChat(f);
      const trace = request(model), resume = model.plan!;
      let stage = 0, correction = "", system = "", contract = "";
      model.plan = (input: ToolRequest) => {
        if (!stage++) {
          system = textOf(input.messages.find(row => row.role === "system")?.content);
          contract = JSON.stringify(input.tools?.find(tool => tool.function.name === "ox_settings_open"));
          return callTool("ox_settings_open", folderHandoff);
        }
        if (stage === 2) {
          correction = textOf(input.messages.at(-1)?.content);
          if (!correction.includes(action)) return completions("Waiting for manual setup.");
        }
        return resume(input);
      };
      const prompt = await begin(f, id);
      const desktop = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
      const phone = await f.open(f.phone, 390, { hash: `#/c/${id}`, language: "zh", touch: true, dark: true });
      try {
        await (prompt ? phone.getByTestId("pending-approval") : phone.getByText(shared ? "Checked the original." : "Waiting for manual setup.", { exact: true }))
          .waitFor({ timeout: 6_000 });
        await shot(phone, `nac-misdirected-${shared ? "shared" : "first"}`);
        for (const page of [desktop, phone]) expect(await page.getByTestId("chat-open-settings").count()).toBe(0);
        expect(correction).toContain("invalid_argument");
        expect(correction).toContain(action);
        expect(correction).not.toContain("awaiting_user");
        expect(contract).toContain("manageSavedFolders");
        expect(contract).toContain(action);
        expect(system).toContain("ox_settings_requestFolder");
        for (const text of ["No folders are granted", "Profile's Files page", "Every ox.* function", path, marker]) expect(system).not.toContain(text);
        if (shared) {
          expect(prompt).toBeUndefined();
          expect(trace.results[0]).toContain("shared");
        } else {
          expect(prompt.options).toEqual(["Approve", "Deny"]);
          expect(prompt.prompt).toContain(folder);
          expect(trace.results).toHaveLength(0);
          expect(JSON.stringify(model.requests)).not.toContain(marker);
          await desktop.getByTestId("pending-approval").waitFor();
          await phone.getByTestId("approval-approve").tap();
        }
        const final = await finish(f, id);
        expect(settingsLinks(final.blocks)).toEqual([]);
        expect(final.blocks.filter((b: { kind: { type: string } }) => b.kind.type === "userText")).toHaveLength(1);
        expect(trace.results[1]).toContain(marker);
        for (const page of [desktop, phone]) {
          await page.getByText("Checked the original.", { exact: true }).waitFor({ timeout: 6_000 });
          expect(await page.getByTestId("chat-open-settings").count()).toBe(0);
        }
        await shot(phone, `nac-misdirected-${shared ? "reused" : "continued"}`);
        expect(await f.json("/api/folders")).toEqual(before);
      } finally { await desktop.context().close(); await phone.context().close(); }
    }
    expect((await f.host.profile.approvalHistory.list()).filter(row => row.action === action)).toMatchObject([{ decision: "approved", scope: "once" }]);
  }, true);
}, 70_000);

test("NAC-25: a saved-share handoff is explicit and cannot follow a denied read", async () => {
  for (const enabled of [false, true]) await project(async (f, _, marker) => {
    const model = await useModel(f), id = await newChat(f), endpoint = `/api/conversations/${id}`;
    if (enabled) {
      let turn = 0, refusal = "";
      model.plan = input => {
        if (!turn++) return callTool("ox_settings_requestFolder", { purpose: "Read directions", path: folder });
        if (turn === 2) return callTool("ox_settings_open", { ...folderHandoff, manageSavedFolders: true });
        refusal = textOf(input.messages.at(-1)?.content);
        return completions("No file was read.");
      };
      const prompt = await begin(f, id);
      await f.json(endpoint + "/respond", "POST", { promptId: prompt.id, answer: "Deny" });
      expect(settingsLinks((await finish(f, id)).blocks)).toEqual([]);
      expect(refusal).toContain("permission_denied");
      expect(JSON.stringify(model.requests)).not.toContain(marker);
      expect((await f.json("/api/folders")).folders).toEqual([]);
    }
    let help = "", step = 0;
    model.plan = input => {
      if (!step++) return callTool("execute", { purpose: "Check the available settings action", source: "return ox.settings.open.help()" });
      if (step === 2) {
        help = textOf(input.messages.at(-1)?.content);
        return callTool("ox_settings_open", { ...folderHandoff, ...enabled ? { manageSavedFolders: true } : {} });
      }
      return completions("Folder settings are available.");
    };
    await f.json(endpoint + "/messages", "POST", { text: "Show me where to manage my saved folder shares." });
    expect(settingsLinks((await finish(f, id)).blocks)).toEqual(["folders"]);
    expect(help.includes("manageSavedFolders")).toBe(enabled);
    const page = await f.open(f.phone, 390, { hash: `#/c/${id}`, touch: true });
    try {
      await page.getByTestId("chat-open-settings").tap({ timeout: 5_000 });
      await page.getByTestId("folder-add").waitFor({ timeout: 5_000 });
      expect((await f.json("/api/folders")).folders).toEqual([]);
    } finally { await page.context().close(); }
    const other = await newChat(f);
    model.plan = input => input.messages.at(-1)?.role === "user"
      ? callTool("ox_settings_open", { purpose: "Check settings", section: "general", manageSavedFolders: true }) : completions("No link.");
    await f.json(`/api/conversations/${other}/messages`, "POST", { text: "Check settings." });
    expect(settingsLinks((await finish(f, other)).blocks)).toEqual([]);
  }, true, enabled);
}, 65_000);

test("NAC-26: an existing update check can recover from the wrong folder route without folder access", async () => {
  await project(async f => {
    const model = await useModel(f), link = await published(f);
    await f.restart();
    await link.save("needs_viewer");
    const id = await newChat(f), endpoint = `/api/conversations/${id}`;
    let step = 0, result = "";
    model.plan = input => {
      if (!step++) return callTool("execute", { purpose: "Check Trail", source: `return ox.settings.open(${JSON.stringify(folderHandoff)})` });
      const response = textOf(input.messages.at(-1)?.content);
      if (step === 2 && response.includes("ox.space.list")) return callTool("ox_space_list", { purpose: "Check Trail", q: "Trail" });
      result = response;
      return completions("Check finished.");
    };
    await f.json(endpoint + "/messages", "POST", { text: "请检查已有空间 Trail 为什么没有自动更新。" });
    const pending = await f.until(() => view(f, id), chat => !!chat.pendingPrompt || !chat.busy);
    expect(settingsLinks(pending.blocks)).toEqual([]);
    expect(pending.pendingPrompt?.prompt).toContain("Check Spaces and updates");
    await f.json(endpoint + "/respond", "POST", { promptId: pending.pendingPrompt.id, answer: "Approve" });
    const final = await finish(f, id);
    expect(settingsLinks(final.blocks)).toEqual([]);
    expect(JSON.parse(result).publication).toMatchObject({ id: link.space.id, status: "needs_viewer" });
    expect((await f.host.profile.approvalHistory.list()).map(row => row.action)).toEqual(["ox.space.list"]);
    expect((await f.json("/api/folders")).folders).toEqual([]);
    expect((await f.json("/api/spaces")).total).toBe(1);
  }, false, true, true);
}, 45_000);

test("NAC-07/11/12 approve one folder in the original chat, continue reading, never create a saved share", async () => {
  await project(async (f, path, marker) => {
    const model = await useModel(f), id = await newChat(f), trace = request(model);
    const prompt = await begin(f, id);
    expect(trace.offered()).toBeTrue();
    expect(prompt?.options).toEqual(["Approve", "Deny"]);
    expect(prompt.prompt).toContain(folder);
    expect(prompt.prompt).toContain("this request");
    expect(prompt.prompt).toContain("model");
    expect(JSON.stringify(model.requests)).not.toContain(marker);
    expect(JSON.stringify(model.requests)).not.toContain("Ask the user to share a folder in Settings");
    expect(JSON.stringify(model.requests)).toContain("not a Space entry");
    expect(await f.json("/api/folders")).toMatchObject({ folders: [] });
    const options = { hash: `#/c/${id}` };
    const mac = await f.open(f.mac, 1280, options);
    const phone = await f.open(f.phone, 390, { ...options, language: "zh", touch: true, dark: true });
    try {
      for (const [page, words, label] of [[mac, "this request", "mac"], [phone, "仅限本次请求", "phone"]] as const) {
        const card = page.getByTestId("pending-approval");
        await card.waitFor({ timeout: 5_000 });
        expect(await card.innerText()).toContain(folder);
        expect(await card.innerText()).toContain(words);
        expect(await card.locator("button").count()).toBe(2);
        if (page === phone) await rotateQuestion(phone, "folder");
        expect(await page.getByTestId("chat-open-settings").count()).toBe(0);
        expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBeTrue();
        await shot(page, `nac-folder-${label}`);
      }
      const [response] = await Promise.all([
        phone.waitForResponse(res => res.url().endsWith(`/api/conversations/${id}/respond`), { timeout: 5_000 }),
        phone.getByTestId("approval-approve").tap(),
      ]);
      expect(response.status()).toBe(200);
      const state = await finish(f, id);
      expect(state.blocks.filter((block: { kind: { type: string } }) => block.kind.type === "userText")).toHaveLength(1);
      expect(trace.results).toHaveLength(2);
      expect(trace.results[1]).toContain(marker);
      expect(trace.results[1]).toContain("route.txt");
      expect(trace.results[1]).not.toContain("other.txt");
      expect(trace.results[1]).not.toContain(".hidden");
      await mac.getByText("Checked the original.", { exact: true }).waitFor({ timeout: 5_000 });
      await phone.getByText("Checked the original.", { exact: true }).waitFor({ timeout: 5_000 });
      await shot(phone, "nac-folder-continued");
      expect(await f.json("/api/folders")).toMatchObject({ folders: [] });
      expect(await readFile(join(path, "route.txt"), "utf8")).toBe(marker);
      expect((await f.host.profile.approvalHistory.list()).filter(row => row.action === action)).toMatchObject([{ decision: "approved", scope: "once" }]);
      const again = request(model);
      const next = await begin(f, id);
      expect(next?.id).toBeString();
      expect(next.id).not.toBe(prompt.id);
      await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: next.id, answer: "Deny" });
      await finish(f, id);
      expect(again.results.join("")).not.toContain(marker);
    } finally { await mac.context().close(); await phone.context().close(); }
  }, true);
}, 65_000);

test("NAC-08/10 a temporary mount never belongs to the workspace, another request or a revoked device", async () => {
  await project(async (f, path, marker) => {
    const model = await useModel(f), id = await newChat(f);
    const trace = request(model, folder, true);
    const grant = await begin(f, id);
    await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: grant.id, answer: "Approve" });
    await finish(f, id);
    expect(trace.results[1]).toContain(marker);
    expect(trace.results[1]).toContain("false");
    expect(await readFile(join(path, "route.txt"), "utf8")).toBe(marker);
    const mount = trace.results[0]?.match(/mounts\/request-[a-f0-9-]+/)?.[0];
    expect(mount).toBeString();
    const file = `${mount}/route.txt`;
    for (const conversation of [id, await newChat(f)]) {
      let called = false;
      model.plan = () => {
        if (called) return completions("Finished.");
        called = true;
        return callTool("execute", { purpose: "Check scope", source: `return await ox.fs.read({ purpose:"Read", path:"/${file}" });` });
      };
      const before = model.requests.length;
      expect(await begin(f, conversation)).toBeUndefined();
      expect(model.requests.length).toBeGreaterThan(before + 1);
      const result = textOf(model.requests.at(-1)?.messages.at(-1)?.content);
      expect(result).not.toContain(marker);
      expect(result).toContain("not_found");
    }
    const { device, token } = await f.host.devices.add("Approving computer", "cli");
    const another = await newChat(f), revoked = request(model), card = await begin(f, another);
    model.hold();
    try {
      await f.json(`/api/conversations/${another}/respond`, "POST", { promptId: card.id, answer: "Approve" }, { authorization: `Bearer ${token}` });
      expect(await f.until(async () => model.active, n => n === 1)).toBe(1);
      const pending = textOf(model.requests.at(-1)?.messages.at(-1)?.content);
      const temporary = pending.match(/mounts\/request-[a-f0-9-]+/)?.[0];
      expect(temporary).toBeString();
      expect((await f.api(`/api/files/content?path=${encodeURIComponent(temporary + "/route.txt")}`)).ok).toBeFalse();
      expect((await f.api(`/api/devices/${device.id}`, "DELETE")).ok).toBeTrue();
    } finally { model.release(); }
    await finish(f, another);
    expect(revoked.results).toHaveLength(2);
    expect(revoked.results[1]).not.toContain(marker);
    expect(revoked.results[1]).not.toContain("route.txt");
    expect((await f.json("/api/folders")).folders).toEqual([]);
  });
}, 60_000);

test("NAC-08/09/10 refuse stale consent, relay, changed directory, Stop and a denied read", async () => {
  await project(async (f, path, marker) => {
    const model = await useModel(f), policy = Approvals.for(join(f.host.paths.profiles, f.host.settings.profile.id, "vm/state"));
    for (const reason of ["relay", "stop", "policy", "directory"]) {
      const id = await newChat(f), trace = request(model);
      const card = await begin(f, id);
      expect(card?.options).toEqual(["Approve", "Deny"]);
      const respond = `/api/conversations/${id}/respond`, payload = { promptId: card.id, answer: "Approve" };
      if (reason === "relay") {
        expect((await f.api(respond, "POST", { ...payload, answer: ["Approve"] })).status).toBe(400);
        expect(() => f.host.profile.respond(id, card.id, "Approve")).toThrow("direct paired workspace");
        const { token } = await f.host.devices.add("Other client", "cli");
        const req = new Request(f.origin + respond, { method: "POST", body: JSON.stringify(payload),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
        requestChannels.set(req, { hostname: "relay.test", client: "203.0.113.5" });
        expect((await handleAPI(f.host, req, new URL(req.url))).status).toBe(403);
        expect((await view(f, id)).pendingPrompt?.id).toBe(card.id);
        await f.json(respond, "POST", { ...payload, answer: "Deny" });
      } else if (reason === "stop") {
        expect(await f.json(`/api/conversations/${id}/stop`, "POST", {})).toMatchObject({ wasRunning: true });
      } else {
        if (reason === "policy") await policy.set(action, "block");
        else {
          await rename(path, path + "-old");
          await mkdir(path);
          await writeFile(join(path, "route.txt"), "Different folder");
        }
        await f.json(respond, "POST", payload);
      }
      const settled = await f.until(() => view(f, id), value => !value.busy);
      expect(settled.busy).toBeFalse();
      expect((await f.api(respond, "POST", payload)).ok).toBeFalse();
      expect(trace.results.length).toBeLessThanOrEqual(1);
      expect(trace.results.join("")).not.toContain(marker);
      if (reason === "policy") await policy.set(action, undefined);
      expect((await f.json("/api/folders")).folders).toEqual([]);
    }
  });
}, 65_000);

test("NAC-09/10 reuse the matching saved share and reject unsafe requests without changing grants", async () => {
  await project(async (f, path, marker) => {
    const model = await useModel(f), id = await newChat(f);
    for (const name of ["~", "~/Library", "~/.private", "~/Documents/../Library", "~/Shortcut", folder + "\nOther"]) {
      const trace = request(model, name);
      expect(await begin(f, id)).toBeUndefined();
      expect(trace.results.join("")).not.toContain(marker);
    }
    const temporary = (await f.json("/api/conversations", "POST", { temporary: true })).id;
    request(model);
    expect(await begin(f, temporary)).toBeUndefined();
    await f.json("/api/folders", "POST", { path: folder, access: "readOnly" });
    const before = await f.json("/api/folders"), trace = request(model);
    expect(await begin(f, id)).toBeUndefined();
    expect(trace.results[1]).toContain(marker);
    expect(await f.json("/api/folders")).toEqual(before);
    expect(await readFile(join(path, "route.txt"), "utf8")).toBe(marker);
  });
  await project(async f => {
    const trace = request(await useModel(f));
    expect(await begin(f, await newChat(f))).toBeUndefined();
    expect(trace.offered()).toBeFalse();
  }, false, false);
}, 80_000);

const connectorSettings = { OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_CONNECTOR_REVIEW: "1", OPENOX_CONNECTOR_SETTINGS: "1" };
const inventory = "/api/folders?review=1";
const directory = (path: string) => `/api/folders/browse?review=1&path=${encodeURIComponent(path)}`;
const connectorHome = (work: Parameters<typeof project>[0], browser = false) => project(work, browser, true, false, connectorSettings);
const proposal = async (f: Fixture, path: string, access = "readOnly") => {
  const { review, target } = await f.json(directory(path));
  return { path, access, review, target, confirm: true };
};

test("NXW-500/501/512 browsing is not a grant and a reviewed path is not another directory", () => connectorHome(async (f, path) => {
  const home = await f.json(directory("~")), list = await f.json(inventory);
  expect(home.review?.scope).toMatchObject({ connection: f.host.profile.id, epoch: f.host.contentEpoch });
  expect(home).toMatchObject({ path: "~", parent: null, shareable: false, folders: [{ name: "Documents", path: "~/Documents" }] });
  expect(home.review).toEqual(list.review);
  expect(home.target).toBeUndefined();
  expect(list.folders).toEqual([]);
  for (const item of ["~/Library", "~/.private", "~/Shortcut", f.host.paths.data, path]) {
    expect((await f.api(directory(item))).ok).toBeFalse();
  }
  const chosen = await proposal(f, folder);
  expect(chosen.review).toEqual(list.review);
  expect(chosen.target).toBeTruthy();
  const patch = (data: object) => f.api(inventory, "PATCH", { ...chosen, ...data });
  for (const field of [{ confirm: false }, { confirm: "true" }, { access: "write" }, { extra: "ignored" }, { target: null }]) {
    expect((await patch(field)).status).toBe(400);
  }
  for (const edit of [{ device: "peer" }, { epoch: f.host.contentEpoch+1 }, { connection: "other" }]) {
    expect((await patch({ review: { ...chosen.review, scope: { ...chosen.review.scope, ...edit } } })).status).toBe(409);
  }
  expect((await patch({ path: "~/Documents" })).status).toBe(409);
  await rename(path, path+" saved");
  await mkdir(path);
  expect((await patch({})).status).toBe(409);
  expect((await f.json(inventory)).folders).toEqual([]);
  process.env.OPENOX_CONNECTOR_SETTINGS = "0";
  expect((await f.api(inventory)).status).toBe(404);
  expect((await patch({})).status).toBe(404);
  expect((await f.json("/api/folders")).folders).toEqual([]);
}), 35_000);

test("NXW-502/504 saving publishes only one current folder and never publishes a failed grant", () => connectorHome(async (f, path, marker) => {
  const change = (data: object) => f.api(inventory, "PATCH", data);
  const first = await proposal(f, folder);
  expect(first.target).toBeTruthy();
  const file = join(f.host.paths.profiles, f.host.profile.id, "vm/state/folders.json");
  await mkdir(file);
  try {
    const failure = await change(first);
    expect(failure.ok).toBeFalse();
    expect(await failure.text()).not.toContain(f.host.paths.data);
    expect((await f.json("/api/folders")).folders).toEqual([]);
  } finally { await rm(file, { recursive: true }); }
  const race = await Promise.all([change(first), change({ ...first, access: "readWrite" })]);
  expect(race.map(res => res.status).sort()).toEqual([200, 409]);
  const saved = await f.json(inventory);
  expect(saved).toEqual(await race.find(res => res.ok)!.json());
  expect(saved.folders).toHaveLength(1);
  expect(JSON.stringify(saved)).not.toContain(path);
  const grant = saved.folders[0];
  expect(grant).toMatchObject({ display: folder, access: race[0]!.ok ? "readOnly" : "readWrite" });
  const unshare = (review: unknown) => change({ id: grant.id, review, confirm: true, access: "stop" });
  const other = "~/Documents/Second/Trail notes";
  await mkdir(join(path, "../Second/Trail notes"), { recursive: true });
  const peer = await f.json("/api/folders", "POST", { path: other, access: "readOnly" });
  expect(peer.id).not.toBe(grant.id);
  expect((await unshare(saved.review)).status).toBe(409);
  const current = await f.json(inventory);
  expect(current.folders).toHaveLength(2);
  await rename(path, path+" moved");
  expect((await unshare(current.review)).status).toBe(200);
  expect((await f.json(inventory)).folders).toMatchObject([{ id: peer.id, display: other, access: "readOnly" }]);
  expect(await readFile(join(path+" moved","route.txt"),"utf8")).toBe(marker);
}), 30_000);

test("NXW-503 a saved folder changes actual file access and Stop leaves the files in place", () => connectorHome(async (f,path,marker) => {
  const first = await proposal(f,folder);
  expect(first.review?.scope.device).toBeTruthy();
  const patch = (body: object) => f.json(inventory,"PATCH",body);
  const saved = await patch(first), id = saved.folders[0].id;
  const access = async (mode: string) => {
    const { review, target } = await proposal(f,folder);
    return patch({ review,target,id,access:mode,confirm:true });
  };
  const model = await useModel(f);
  const attempt = async () => {
    const chat = await newChat(f);
    let result = "", called = false;
    model.plan = (input: ToolRequest) => {
      if (!called) {
        called = true;
        return callTool("execute", { purpose: "Check the saved project", source: `
          const mount = ${JSON.stringify("/mounts/"+id+"/")};
          const contents = await ox.fs.read({purpose:"Read the route",path:mount+"route.txt"}).then(r=>r.text,()=>"unavailable");
          const saved = await ox.fs.write({purpose:"Save the note",path:mount+"note.txt",content:"Trail map"}).then(()=>true,()=>false);
          return {contents,saved};` });
      }
      result = textOf(input.messages.at(-1)?.content);
      return completions("Checked.");
    };
    expect(await begin(f,chat)).toBeUndefined();
    await finish(f,chat);
    return JSON.parse(result);
  };
  expect(await attempt()).toEqual({ contents: marker, saved: false });
  expect((await access("readWrite")).folders[0]).toMatchObject({id,access:"readWrite"});
  expect(await attempt()).toEqual({ contents: marker, saved: true });
  expect((await access("readOnly")).folders[0]).toMatchObject({id,access:"readOnly"});
  expect(await attempt()).toEqual({ contents: marker, saved: false });
  await f.restart();
  const checked = await f.json(inventory);
  expect(checked.folders[0]).toMatchObject({id,display:folder,access:"readOnly"});
  const stopped = await patch({id,review:checked.review,access:"stop",confirm:true});
  expect(stopped.folders).toEqual([]);
  expect(await readFile(join(path,"note.txt"),"utf8")).toBe("Trail map");
  expect(await readFile(join(path,"route.txt"),"utf8")).toBe(marker);
}), 75_000);

test.if(process.platform === "darwin")("NXW-505/512 paired Settings manage only a reviewed folder on the selected computer", async () => {
  const work = await mkdtemp(join(tmpdir(),"native-agent-"));
  try {
    const executable = await workspaceCaller(work,"workspace-identity");
    for (const action of ["folders-off","folders"]) await project(async (f,path,marker) => {
      const model = await useModel(f), before = await f.json("/api/permissions");
      const input = { origin:f.origin,cookie:f.phone,peer:f.mac,connection:f.host.profile.id,work,action };
      const child = Bun.spawn([executable],{ stdin:new Blob([JSON.stringify(input)]),stdout:"pipe",stderr:"inherit",timeout:40000 });
      const result = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(result.trim()).toBe(action);
      expect((await f.json("/api/folders")).folders).toEqual([]);
      expect(await readFile(join(path,"route.txt"),"utf8")).toBe(marker);
      expect(await f.json("/api/permissions")).toEqual(before);
      expect(model.requests).toHaveLength(0);
      expect(f.opened).toEqual([]);
    },false,true,false,{...connectorSettings,OPENOX_CONNECTOR_SETTINGS:action==="folders"?"1":"0"});
  } finally { await rm(work,{ recursive:true,force:true }); }
}, 120_000);

for (const compact of [false, true]) test(`NXW-506/507/511 original connector directory and checked shares on ${compact ? "touch" : "desktop"}`, () =>
  connectorHome(async (f,path,marker) => {
    const model = await useModel(f), before = await f.json("/api/permissions");
    const page = await f.open(compact ? f.phone : f.mac,compact ? 375 : 1280,{ language:compact ? "zh" : "en",dark:compact,touch:compact });
    const id = (name: string) => page.getByTestId(name);
    const back = page.locator('[data-testid="settings-back"]:visible'), draft = id("composer-input");
    const review = id("folder-confirm"), choose = review.getByTestId("dialog-confirm");
    const requests: string[] = [], reads: string[] = [];
    try {
      await draft.fill("Keep my draft when sharing");
      page.on("request", req => {
        const url = new URL(req.url());
        if (!/^\/api\/(folders|connectors)\b/.test(url.pathname)) return;
        if (req.method() !== "GET") requests.push(req.method()+" "+url.pathname+url.search);
        else if (url.pathname === "/api/folders") reads.push(url.search);
      });
      await page.evaluate(() => { location.hash = "#/settings/services"; });
      await id("folders-empty").waitFor();
      await shot(page,`share-directory-${compact}`);
      await id("connector-see-all-productivity").click();
      expect(await id("folder-add").count()).toBe(0);
      expect(await id("connector-advanced").count()).toBe(0);
      await back.click();
      const query = id("connector-search"), github = page.locator('[data-testid="connector-row"][data-domain="github.com"]');
      await query.fill("github.com");
      await github.getByTestId("connector-row-action").click();
      await id("connector-review").waitFor();
      await id("connector-cancel").click();
      await back.click();
      expect(await query.inputValue()).toBe("github.com");
      await id("folder-add").click();
      await id("folder-entry").filter({hasText:"Documents"}).click();
      await id("folder-access-readWrite").check();
      await id("folder-entry").filter({hasText:"Trail notes"}).click();
      await id("folder-where").filter({hasText:folder}).waitFor();
      expect(await id("folder-access-readOnly").isChecked()).toBeTrue();
      await id("folder-share").click();
      await review.waitFor({timeout:4000});
      expect(await review.innerText()).toContain(folder);
      expect(await review.innerText()).toContain(compact ? "只读" : "Read only");
      await shot(page,`share-confirm-${compact}`);
      await review.getByTestId("dialog-cancel").click();
      expect(requests).toEqual([]);
      await id("folder-share").click();
      await choose.click();
      const row = id("folder-row");
      await row.filter({hasText:folder}).waitFor();
      expect((await f.json(inventory)).folders).toMatchObject([{display:folder,access:"readOnly"}]);
      await id("folder-menu").click();
      await id("folder-read-write").click();
      await choose.click();
      await row.filter({hasText:compact ? "可读可编辑" : "Read and edit"}).waitFor();
      expect((await f.json(inventory)).folders[0].access).toBe("readWrite");
      expect(await noSideScroll(page)).toBeTrue();
      await shot(page,`share-saved-${compact}`);
      await id("folder-menu").click();
      await id("folder-stop").click();
      expect(await review.innerText()).toContain(folder);
      await choose.click();
      await id("folders-empty").waitFor();
      expect((await f.json(inventory)).folders).toEqual([]);
      expect(requests).toEqual(Array(3).fill("PATCH "+inventory));
      expect(reads.length).toBeGreaterThan(3);
      expect(reads.every(query => query === "?review=1")).toBeTrue();
      expect(await readFile(join(path,"route.txt"),"utf8")).toBe(marker);
      expect(await query.inputValue()).toBe("github.com");
      await id("settings-close").click();
      expect(await draft.inputValue()).toBe("Keep my draft when sharing");
      expect(model.requests).toHaveLength(0);
      expect(await f.json("/api/permissions")).toEqual(before);
      expect(f.opened).toEqual([]);
    } finally { await page.context().close(); }
  },true),65_000);

test("NXW-506/510 missing list, stale directory and lost reply stay recoverable without replay", () => connectorHome(async f => {
  const page = await f.open(f.mac,1280), id = (key: string) => page.getByTestId(key);
  const changes: string[] = [];
  try {
    await id("composer-input").waitFor();
    let broken = true;
    await page.route("**/api/folders?review=1",async route => {
      if (route.request().method() === "GET") {
        if (broken) return route.fulfill({status:503,json:{error:"unavailable"}});
        return route.continue();
      }
      changes.push(route.request().method());
      await route.fetch();
      return route.abort();
    });
    await page.evaluate(() => { location.hash = "#/settings/services"; });
    await id("folders-retry").waitFor({timeout:4000});
    expect(await id("folders-empty").count()).toBe(0);
    expect(await id("folder-add").count()).toBe(0);
    broken = false;
    await id("folders-retry").click();
    await id("folder-add").click();
    await id("folder-entry").filter({hasText:"Documents"}).click();
    await page.route(url => url.pathname === "/api/folders/browse" && url.searchParams.get("path") === folder,
      route => route.fulfill({status:503,json:{error:"unavailable"}}),{times:1});
    await id("folder-entry").filter({hasText:"Trail notes"}).click();
    await id("folder-retry").waitFor();
    expect(await id("folder-share").isDisabled()).toBeTrue();
    await id("folder-retry").click();
    await id("folder-where").filter({hasText:folder}).waitFor();
    await id("folder-share").click();
    await id("folder-confirm").getByTestId("dialog-confirm").click();
    await id("folder-check").waitFor();
    expect((await f.json(inventory)).folders).toHaveLength(1);
    await shot(page,"share-lost");
    broken = true;
    await id("folder-check").click();
    await id("folders-retry").waitFor({timeout:4000});
    expect(changes).toEqual(["PATCH"]);
    broken = false;
    await id("folders-retry").click();
    await id("folder-row").filter({hasText:folder}).waitFor();
    expect(changes).toEqual(["PATCH"]);
    await id("folder-menu").click();
    await id("folder-stop").click();
    await f.json("/api/folders","POST",{path:folder,access:"readWrite"});
    await id("folder-confirm").getByTestId("dialog-confirm").click();
    await id("folder-check").click();
    await id("folder-row").filter({hasText:"Read and edit"}).waitFor();
    expect((await f.json(inventory)).folders[0].access).toBe("readWrite");
    expect(changes).toEqual(["PATCH","PATCH"]);
  } finally { await page.context().close(); }
},true),55_000);

test("NXW-507 advanced service handoff opens the original list, never setup or a grant", () => connectorHome(async f => {
  const page = await f.open(f.mac,1280,{hash:"#/settings/services?review=advanced"});
  try {
    await page.getByTestId("service-search").waitFor({timeout:4000});
    expect(await page.getByTestId("connector-review").count()).toBe(0);
    await page.locator('[data-testid="settings-back"]:visible').click();
    await page.getByTestId("folders-empty").waitFor();
    expect((await f.json(inventory)).folders).toEqual([]);
    expect(f.opened).toEqual([]);
  } finally { await page.context().close(); }
},true),30_000);

test("FA-06–08 browse a home containing Host data, retry safely and share only the selected project", async () => {
  await project(async f => {
    const browse = await f.api("/api/folders/browse?path=~");
    expect(browse.status).toBe(200);
    expect(await browse.json()).toMatchObject({ path: "~", parent: null, shareable: false, folders: [{ name: "Documents" }] });
    for (const path of ["~", "~/Library", f.host.paths.data, "~/Shortcut"]) {
      expect((await f.api("/api/folders", "POST", { path, access: "readOnly" })).status).toBe(403);
    }
    const phone = await f.open(f.phone, 390, { touch: true, hash: "#/settings/services" });
    const share = phone.getByTestId("folder-share");
    const delay = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
    try {
      await phone.getByTestId("folder-add").tap({ timeout: 6_000 });
      await phone.getByTestId("folder-entry").filter({ hasText: "Documents" }).tap();
      await phone.getByTestId("folder-where").filter({ hasText: "~/Documents" }).waitFor();
      await phone.route(url => url.pathname === "/api/folders/browse" && url.searchParams.get("path") === folder, async route => {
        started.resolve();
        await delay.promise;
        await route.fulfill({ status: 503, json: { error: "Not available." } });
      }, { times: 1 });
      await phone.getByTestId("folder-entry").filter({ hasText: "Trail notes" }).tap();
      await started.promise;
      expect(await share.isDisabled()).toBeTrue();
      delay.resolve();
      await phone.getByTestId("folder-retry").waitFor({ timeout: 4_000 });
      expect(await share.isDisabled()).toBeTrue();
      expect(await phone.getByTestId("folder-up").isEnabled()).toBeTrue();
      await shot(phone, "fa-folder-retry");
      await phone.getByTestId("folder-retry").tap();
      await phone.getByTestId("folder-where").filter({ hasText: folder }).waitFor();
      expect(await phone.getByTestId("folder-access-readOnly").isChecked()).toBeTrue();
      expect(await share.isEnabled()).toBeTrue();
      await shot(phone, "fa-folder-target");
      await share.tap();
      await phone.getByTestId("folder-row").waitFor();
      expect((await f.json("/api/folders")).folders).toMatchObject([{ display: folder, access: "readOnly" }]);
    } finally { delay.resolve(); await phone.context().close(); }
  }, true, false);
}, 65_000);

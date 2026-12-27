import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { discoverySettings } from "./fixtures/discovery-records";
import { addGoal, goalConversation, goalList } from "./fixtures/goal-records";
import { fixture, shot } from "./fixtures/model-browser";
import { workspaceCaller } from "./fixtures/workspace-caller";

const settings = { ...discoverySettings, OPENOX_DEVICE_CONTINUITY: "1" };

test("NXW-110: a requested Goal, approved progress and denied update reach the original rich dialog", () => fixture(async f => {
  const { goal, model, reminder, schedule } = await goalConversation(f);
  const turns = model.requests.length;
  for (const width of [1200, 390]) {
    const touch = width < 600;
    const page = await f.open(touch ? f.phone : f.mac, width, { hash: `#/goals/${goal.id}`, touch, language: touch ? "zh" : "en", dark: touch });
    try {
      const detail = page.getByTestId("goal-dialog");
      await detail.waitFor();
      expect(await detail.getByTestId("goal-description").innerText()).toBe(goal.outcome);
      const history = await detail.getByTestId("goal-activity").innerText();
      expect(history).toContain("A date agreed");
      expect(history).toContain("Thursday evening works for everyone.");
      expect(history).not.toContain("Friday instead");
      expect(await detail.getByTestId("goal-active").locator(".goal-active-row").count()).toBe(2);
      await shot(page, `goal-detail-${width}`);
      expect(await detail.getByTestId(`goal-active-${schedule}`).innerText()).toContain(touch ? "已暂停" : "Paused");
      for (const id of [reminder, schedule]) {
        await detail.getByTestId(`goal-active-${id}`).click();
        await page.getByTestId("task-dialog").waitFor();
        await shot(page, `goal-${id === reminder ? "reminder" : "schedule"}-${width}`);
        await page.getByTestId("task-close").click();
        await page.getByTestId("task-dialog").waitFor({ state: "detached" });
      }
      await detail.getByTestId("goal-dialog-close").click();
      await page.getByTestId("goal-dialog").waitFor({ state: "detached" });
      expect(await page.getByTestId(`goal-open-${goal.id}`).locator(".goal-row-status").innerText()).toBe("Thursday evening works for everyone.");
      expect(await goalList(f)).toEqual([goal]);
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(turns);
}, settings, { name: "goal-outcome" }), 75_000);

test("NXW-107: a withdrawn row menu must not draft the previous Goal", () => fixture(async f => {
  const neighbor = await addGoal(f, "Find a train");
  const goal = await addGoal(f, "Museum day");
  const page = await f.open(f.mac, 1200, { hash: "#/goals" });
  try {
    const opener = page.getByTestId(`goal-row-menu-${goal.id}`);
    await page.getByTestId(`goal-row-${goal.id}`).hover();
    await opener.click();
    await page.getByTestId("goal-discuss").waitFor();
    await f.json(`/api/goals/${goal.id}`, "DELETE", { expectedRevision: goal.revision });
    await opener.waitFor({ state: "detached" });
    await page.getByTestId(`goal-row-${neighbor.id}`).waitFor();
    await shot(page, "withdrawn-row");
    expect(await page.getByTestId("goal-discuss").count()).toBe(0);
    expect((await f.json("/api/conversations")).items).toHaveLength(0);
  } finally { await page.context().close(); }
}, settings, { name: "goal-withdrawn" }), 40_000);

test("NXW-107: a superseded Goal dialog cannot put old terms into Main", () => fixture(async f => {
  const goal = await addGoal(f, "Find a guide", "Choose a morning.");
  const page = await f.open(f.phone, 390, { hash: "#/goals", touch: true });
  try {
    await page.getByTestId(`goal-open-${goal.id}`).tap();
    await page.getByTestId("goal-dialog").waitFor();
    await f.json(`/api/goals/${goal.id}`, "PATCH", { expectedRevision: goal.revision, title: "Evening guide", outcome: "Choose an evening." });
    await page.getByTestId("goal-dialog-menu").tap();
    await page.getByTestId("goal-discuss").tap();
    const field = page.getByTestId("composer-input"), error = page.getByTestId("goal-draft-error");
    await error.or(field).first().waitFor();
    await shot(page, "changed-detail");
    expect(await field.count()).toBe(0);
    expect(await error.isVisible()).toBeTrue();
    await page.getByTestId("goal-draft-refresh").tap();
    await page.getByText("Evening guide", { exact: true }).first().waitFor();
    await page.getByTestId(`goal-row-menu-${goal.id}`).tap();
    await page.getByTestId("goal-subgoal").tap();
    await field.waitFor();
    expect(await field.inputValue()).toContain("Evening guide");
    expect((await f.json("/api/conversations")).items).toHaveLength(0);
  } finally { await page.context().close(); }
}, settings, { name: "goal-stale" }), 40_000);

test("NXW-107: a late read and a failed read never redirect to a Goal draft", () => fixture(async f => {
  const goal = await addGoal(f, "Gallery map");
  const page = await f.open(f.mac, 1200, { hash: "#/goals" });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  try {
    const target = `**/api/goals/${goal.id}`;
    await page.route(target, route => route.fulfill({ status: 503 }), { times: 1 });
    const discuss = async () => {
      await page.getByTestId(`goal-row-${goal.id}`).hover();
      await page.getByTestId(`goal-row-menu-${goal.id}`).click();
      await page.getByTestId("goal-discuss").click();
    };
    await discuss();
    await page.getByTestId("goal-draft-error").or(page.getByTestId("composer-input")).first().waitFor();
    expect(page.url()).toEndWith("#/goals");
    await page.getByTestId("goal-draft-refresh").click();
    await page.route(target, async route => {
      const response = await route.fetch();
      entered.resolve(); await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await discuss();
    await entered.promise;
    await page.goto(`${f.origin}/#/ideas`);
    await page.getByTestId("discovery-title").waitFor();
    const finished = page.waitForResponse(response => response.url().endsWith(`/api/goals/${goal.id}`));
    release.resolve();
    await (await finished).finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(page.url()).toEndWith("#/ideas");
    await page.goto(`${f.origin}/#/main`);
    expect(await page.getByTestId("composer-input").inputValue()).toBe("");
  } finally { release.resolve(); await page.context().close(); }
}, settings, { name: "goal-late" }), 45_000);

test("NXW-108/111: conversation choices, occupied Main and touch controls stay distinct", () => fixture(async f => {
  const goal = await addGoal(f, "Choose an evening", "Pick one date.");
  const page = await f.open(f.phone, 375, { hash: "#/goals", touch: true, language: "zh", dark: true });
  try {
    const menu = page.getByTestId(`goal-row-menu-${goal.id}`), open = page.getByTestId(`goal-open-${goal.id}`);
    await menu.waitFor();
    await shot(page, "goal-touch");
    const menus = [menu, page.getByTestId("goals-menu")];
    await open.tap();
    menus.push(page.getByTestId("goal-dialog-menu"), page.getByTestId("goal-dialog-close"));
    for (const button of menus) {
      const box = await button.boundingBox();
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId("goal-dialog-close").tap();
    for (const area of ["health", "relationships", "finance", "career", "interests", "productivity", "else"]) {
      await page.getByTestId(`goal-create-${area}`).tap();
      const dialog = page.getByTestId("goal-create-dialog");
      await dialog.waitFor();
      if (area === "else") await shot(page, "choose-area");
      await dialog.getByTestId("dialog-cancel").tap();
      await dialog.waitFor({ state: "detached" });
    }
    await page.getByTestId("goal-create-career").tap();
    await page.getByTestId("goal-create-dialog").getByTestId("dialog-confirm").tap();
    const field = page.getByTestId("composer-input");
    expect(await field.inputValue()).toContain("事业");
    await field.fill("Keep this draft");
    await page.goto(`${f.origin}/#/goals`);
    await menu.tap();
    await page.getByTestId("goal-discuss").tap();
    expect(await field.inputValue()).toBe("Keep this draft");
    expect(await goalList(f)).toEqual([goal]);
    expect((await f.json("/api/conversations")).items).toHaveLength(0);
  } finally { await page.context().close(); }
}, settings, { name: "goal-touch" }), 65_000);

test("NXW-106a: the Goal does not hide a failed schedule read behind a real reminder", () => fixture(async f => {
  const { goal, reminder, schedule } = await goalConversation(f);
  const page = await f.open(f.phone, 390, { hash: "#/main", touch: true });
  try {
    await page.getByTestId("composer-input").waitFor();
    await page.route("**/api/schedules", route => route.fulfill({ status: 503 }));
    await page.goto(`${f.origin}/#/goals`);
    const open = page.getByTestId(`goal-open-${goal.id}`);
    await open.tap();
    const detail = page.locator('dialog[open][data-testid="goal-dialog"]');
    await detail.getByTestId(`goal-active-${reminder}`).waitFor();
    expect(await detail.getByTestId(`goal-active-${schedule}`).count()).toBe(0);
    await shot(page, "schedule-failed");
    expect(await detail.getByTestId("goal-tasks-error").isVisible()).toBeTrue();
    await page.unroute("**/api/schedules");
    await detail.getByTestId("goal-reload-tasks").tap();
    await detail.getByTestId(`goal-active-${schedule}`).waitFor();
    expect(await detail.getByTestId("goal-tasks-error").count()).toBe(0);
    expect(await goalList(f)).toEqual([goal]);
  } finally { await page.context().close(); }
}, settings, { name: "goal-tasks" }), 50_000);

test("NXW-109a: a Goal moved between lists offers the operation for the current revision", () => fixture(async f => {
  const goal = await addGoal(f, "Gallery visit");
  const page = await f.open(f.phone, 390, { hash: "#/goals", touch: true });
  try {
    const box = page.getByTestId(`goal-complete-${goal.id}`);
    await box.waitFor();
    let count = 0;
    await page.route(`**/api/goals/${goal.id}`, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      const response = await route.fetch();
      count++;
      await route.fulfill(count === 1 ? { status: 503 } : { response });
    });
    await box.tap();
    await page.getByTestId("goal-action-reload").click();
    await box.waitFor({ state: "detached" });
    await page.getByTestId("goals-menu").tap();
    await page.getByTestId("goal-show-completed").tap();
    await box.waitFor();
    expect(await box.isChecked()).toBeTrue();
    expect(await box.getAttribute("aria-label")).toBe("Reopen goal");
    await page.getByTestId(`goal-row-menu-${goal.id}`).tap();
    expect(await page.getByTestId("goal-complete-menu").innerText()).toBe("Reopen");
    await page.getByTestId("goal-complete-menu").tap();
    await page.waitForFunction(id => document.querySelector(`[data-testid="goal-complete-${id}"]`)?.getAttribute("aria-label") === "Mark goal complete", goal.id);
    expect(await box.isChecked()).toBeFalse();
    expect(await goalList(f)).toMatchObject([{ id: goal.id, completed: false, revision: 3 }]);
    expect(count).toBe(2);
  } finally { await page.context().close(); }
}, settings, { name: "goal-moves" }), 55_000);

test.if(process.platform === "darwin")("NXW-105/106/109: paired Apple Goals preserve the original work, owner and revision through a lost reply", async () => {
  const work = await mkdtemp(join(tmpdir(), "paired-goals-"));
  try {
    const app = await workspaceCaller(work, "workspace-goals");
    await fixture(async f => {
      for (let i = 1; i <= 11; i++) await addGoal(f, `Route ${i}`);
      const other = await addGoal(f, "Previous visit");
      await f.json(`/api/goals/${other.id}`, "PATCH", { expectedRevision: other.revision, completed: true });
      const { goal, model, reminder, schedule } = await goalConversation(f);
      const turns = model.requests.length, writes: string[] = [];
      const original = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(request: Request, mutation: boolean, action: () => Promise<T>) => {
        if (!mutation || new URL(request.url).pathname !== `/api/goals/${goal.id}`) return original(request, mutation, action);
        writes.push(request.method);
        const result = await original(request, mutation, action);
        if (writes.length === 1) throw new HTTPError(503, "Response lost after saving");
        return result;
      };
      const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id, goal: goal.id, reminder, schedule };
      const child = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
      expect(await child.exited).toBe(0);
      expect((await new Response(child.stdout).text()).trim()).toBe("reviewed");
      expect(writes).toEqual(["PATCH", "PATCH", "PATCH", "DELETE"]);
      expect(await goalList(f)).toHaveLength(12);
      expect((await f.json("/api/todos")).todos).toHaveLength(3);
      expect((await f.json("/api/schedules")).schedules).toMatchObject([{ id: schedule, state: "paused" }]);
      expect(model.requests).toHaveLength(turns);
    }, settings, { name: "goal-paired", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 100_000);

test("TGP-08: a task's end time and interval reach the iPhone and Mac views on the person's own clock", async () => {
  const work = await mkdtemp(join(tmpdir(), "task-text-"));
  try {
    const app = await workspaceCaller(work, "workspace-task-text"), ends = "2026-12-27T21:38:05Z";
    const lines = ['"Check the report"', '"Add a to-do"', "every 600 seconds", "Ends (UTC):", ends, '"every 600 seconds"', "Notify me of results"];
    const shown = async (text: string) => {
      const child = Bun.spawn([app], { stdin: new Blob([JSON.stringify(text)]), stdout: "pipe", stderr: "inherit", env: { ...process.env, TZ: "America/Los_Angeles" } });
      const out = await new Response(child.stdout).json() as string[];
      expect(await child.exited).toBe(0);
      return out.map(value => value.replaceAll("\u202f", " ").split("\n"));
    };
    const [english, chinese] = await shown(lines.join("\n"));
    expect(english!.slice(3, 5)).toEqual(["Ends:", "Dec 27, 2026 at 1:38 PM"]);
    expect(chinese![4]).toBe("2026年12月27日 13:38");
    expect(english![2]).toBe("Every 10 minutes");
    // The person's own words stay as they are, and a time that can't be read stays labelled UTC.
    expect([english![0], english![5]]).toEqual([lines[0]!, lines[5]!]);
    expect((await shown("Ends (UTC):\nlater"))[0]).toEqual(["Ends (UTC):", "later"]);
    // As an earlier Host says it.
    expect((await shown(`Access ends (UTC):\n${ends}`))[0]).toEqual(["Ends:", "Dec 27, 2026 at 1:38 PM"]);
    const catalog = await Bun.file(join(ROOT, "apps/native/Shared/Localizable.xcstrings")).json() as { strings: Record<string, { localizations?: Record<string, { stringUnit?: { value: string } }> }> };
    expect(catalog.strings["Ends:"]?.localizations?.["zh-Hans"]?.stringUnit?.value).toBe("结束时间：");
  } finally { await rm(work, { recursive: true, force: true }); }
}, 180_000);

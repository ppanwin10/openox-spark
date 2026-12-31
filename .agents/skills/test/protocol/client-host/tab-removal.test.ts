import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, shot, shots, type Fixture } from "./fixtures/model-browser";
import { macWorkspaceCaller } from "./fixtures/workspace-caller";
import { newChat, useModel } from "./fixtures/held-model";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0314: a page or Space the person doesn't use leaves the left navigation: held or dragged, it shows a trash can below, and dropped there its tab is gone (TAB-01–TAB-07).
const gates = { OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1", OPENOX_CONNECTOR_SETTINGS: "1", OPENOX_COMPUTER_PAGE: "1" };
type Arrangement = { tabs: string[]; others: string[]; removed?: string[] };
const saved = async (f: Fixture) => (await f.json<{ appNavigation: Arrangement | null }>("/api/settings")).appNavigation;
const put = (f: Fixture, value: unknown) => f.api("/api/settings/app-navigation", "PUT", value);
async function space(f: Fixture, name: string, placement: "main" | "sidebar") {
  const entry = `artifacts/${name.toLowerCase()}.html`;
  expect((await f.api(`/api/files/content?path=${encodeURIComponent(entry)}`, "PUT", `<h1>${name}</h1>`)).status).toBe(201);
  return (await f.json<{ space: { id: string } }>("/api/spaces", "POST", { name, entryPath: entry, placement }, { "idempotency-key": crypto.randomUUID() })).space.id;
}
const places = async (f: Fixture) => { const nav = await f.json<{ main: { name: string }[]; sidebar: { name: string }[] }>("/api/spaces/navigation"); return [nav.main.map(item => item.name), nav.sidebar.map(item => item.name)]; };
/** Its middle; while the page starts, the navigation is drawn again and an element can be gone for a moment. */
async function middle(page: Page, testID: string) {
  for (let turn = 0; turn < 100; turn++) {
    const box = await page.getByTestId(testID).first().boundingBox({ timeout: 5_000 }).catch(() => null);
    if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.waitForTimeout(50);
  }
  throw new Error(`${testID} isn't there`);
}
const shown = (page: Page) => page.getByTestId("app-trash").evaluateAll(list => list.some(node => getComputedStyle(node).visibility !== "hidden" && Number(getComputedStyle(node).opacity) > 0.9));
const rows = (page: Page) => page.locator(".app-sidebar .app-row-wrap[data-move] .app-row-label").allInnerTexts();
const tabs = (page: Page) => page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(list => list.map(tab => tab.getAttribute("aria-label")));
const rail = (page: Page) => page.getByTestId("desktop-rail").locator(".muse-rail-pages a").evaluateAll(list => list.map(link => link.getAttribute("aria-label")));

/** A finger held on `from`, moved to `to`, and let go unless `keep`. */
async function finger(page: Page, from: { x: number; y: number }, to?: { x: number; y: number }, keep = false, steps = 10) {
  const cdp = await page.context().newCDPSession(page), touch = (type: string, at?: { x: number; y: number }) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: at ? [at] : [] });
  await touch("touchStart", from);
  await page.waitForTimeout(500);
  if (to) for (let step = 1; step <= steps; step++) { await touch("touchMove", { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps }); await page.waitForTimeout(16); }
  await page.waitForTimeout(250);
  if (!keep) await touch("touchEnd");
  return { end: () => touch("touchEnd"), cancel: () => touch("touchCancel") };
}

test("TAB-01 the Host keeps which of Feed, Ideas and Goals were removed: each page once, only those three; an app that knows nothing of it names every page in each move and brings none back; it stays through a restart, and an earlier version still reads the arrangement", async () => {
  await fixture(async f => {
    const others = ["computer", "connectors", "library"];
    expect((await put(f, { tabs: ["ideas", "goals"], others, removed: ["feed"] })).status).toBe(200);
    expect(await saved(f)).toEqual({ tabs: ["ideas", "goals"], others, removed: ["feed"] });
    for (const wrong of [["library"], ["computer"], ["feed", "feed"], ["ideas"], ["space:abc"], "feed", [3]]) {
      expect([wrong, (await put(f, { tabs: ["ideas", "goals"], others, removed: wrong })).status]).toEqual([wrong, 400]);
    }
    // An older app moves something. It lists every page the Host has, and hears back what it sent.
    const sent = { tabs: ["goals", "ideas"], others: ["feed", ...others] }, reply = await put(f, sent);
    expect([reply.status, await reply.json()]).toEqual([200, { appNavigation: sent }]);
    expect(await saved(f)).toEqual({ tabs: ["goals", "ideas"], others, removed: ["feed"] });
    // As it is kept, an earlier version finds the arrangement it knows, not one it would throw away.
    const file = f.host.paths.settings, kept = JSON.parse(await readFile(file, "utf8"));
    expect([kept.appNavigation, kept.navigationRemoved]).toEqual([{ tabs: ["goals", "ideas"], others }, ["feed"]]);
    await f.restart();
    expect(await saved(f)).toEqual({ tabs: ["goals", "ideas"], others, removed: ["feed"] });
    // That version has moved Feed in the meantime: it is there, and nothing else is lost.
    await f.restart(async () => { await writeFile(file, JSON.stringify({ ...kept, appNavigation: { tabs: ["feed", "ideas"], others: ["goals", ...others] } })); });
    expect(await saved(f)).toEqual({ tabs: ["feed", "ideas"], others: ["goals", ...others] });
    // An app that knows of it puts a page back by placing it.
    expect((await put(f, { tabs: ["ideas"], others, removed: ["feed", "goals"] })).status).toBe(200);
    expect((await put(f, { tabs: ["ideas", "goals"], others, removed: ["feed"] })).status).toBe(200);
    expect(await saved(f)).toEqual({ tabs: ["ideas", "goals"], others, removed: ["feed"] });
  }, gates, { browser: false });
}, 60_000);

test("TAB-02 on a phone a held Feed, Ideas, Goals or Space shows the trash can below; Main chat, Computer, Connectors and Library don't; let go on it the tab is gone from the sidebar, the tab bar and the other devices, and Undo brings it back to its place", async () => {
  await fixture(async f => {
    const trip = await space(f, "Trip", "sidebar");
    const page = await f.open(f.phone, 390, { language: "zh", touch: true, dark: true });
    await page.getByTestId("app-tabbar").waitFor();
    const before = await tabs(page);
    expect(before).toEqual(["主对话", "动态", "灵感", "目标", "电脑"]);
    const other = await f.open(f.mac, 1280);
    await other.getByTestId("desktop-rail").waitFor();
    await page.getByTestId("app-menu-button").tap();
    await page.getByTestId("app-row-feed").waitFor();
    await page.waitForTimeout(400);
    const all = await rows(page);
    expect(await shown(page)).toBe(false);
    for (const [row, can] of [["computer", false], ["connectors", false], ["library", false], ["feed", true], ["ideas", true], ["goals", true], [`space-${trip}`, true]] as const) {
      const held = await finger(page, await middle(page, `app-row-${row}`), undefined, true);
      expect([row, can ? await f.until(() => shown(page), there => there) : await shown(page)]).toEqual([row, can]);
      await held.end();
      await page.waitForTimeout(350);
      expect(await shown(page)).toBe(false);
    }
    expect(await rows(page)).toEqual(all);

    // Over it, it says so and the rows close up; away from it again everything is as it was.
    const start = await middle(page, "app-row-feed"), held = await finger(page, start, { x: start.x + 1, y: start.y + 1 }, true);
    const can = await middle(page, "app-trash");
    await held.cancel();
    await page.waitForTimeout(350);
    expect(can.y).toBeGreaterThan(700);
    // Jump straight to the can: crossing Ideas first would already have closed the gap.
    const second = await middle(page, "app-row-ideas"), over = await finger(page, start, can, true, 1);
    expect(await page.getByTestId("app-trash").getAttribute("data-over")).toBe("");
    expect(await f.until(async () => Math.round((await middle(page, "app-row-ideas")).y), y => y === Math.round(start.y))).toBe(Math.round(start.y));
    expect(await page.locator(".app-sidebar-scroll").evaluate(list => getComputedStyle(list).maskImage)).toBe("none");
    await shot(page, "trash-phone-zh");
    await over.cancel();
    await page.waitForTimeout(350);
    expect([await rows(page), Math.round((await middle(page, "app-row-ideas")).y)]).toEqual([all, Math.round(second.y)]);
    expect(await saved(f)).toBeNull();

    await finger(page, start, can);
    await f.until(async () => (await rows(page)).includes("动态"), left => !left);
    expect(await rows(page)).toEqual(all.filter(name => name !== "动态"));
    expect(await f.until(async () => (await saved(f))?.removed, removed => !!removed?.length)).toEqual(["feed"]);
    expect(await tabs(page)).toEqual(["主对话", "灵感", "目标", "电脑"]);
    expect(await f.until(async () => (await rail(other)).includes("Feed"), left => !left)).toBe(false);
    const note = page.getByTestId("toast-info").last();
    expect(await note.innerText()).toContain("已移走“动态”");
    // The whole note is on the screen, two lines or not.
    await page.waitForTimeout(300);
    const noteBox = (await note.boundingBox())!;
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(844 - 8);
    await shot(page, "trash-phone-gone-zh");
    await note.getByRole("button", { name: "撤销" }).tap();
    await f.until(async () => (await rows(page)).includes("动态"), back => back);
    expect(await rows(page)).toEqual(all);
    expect(await f.until(async () => (await saved(f))!.removed ?? [], removed => !removed.length)).toEqual([]);
    expect(await tabs(page)).toEqual(before);

    // Undo brings back this one only: what was removed or moved since stays as it is.
    await finger(page, start, can);
    await f.until(async () => (await rows(page)).includes("动态"), left => !left);
    await finger(page, await middle(page, "app-row-goals"), can);
    await f.until(async () => (await rows(page)).includes("目标"), left => !left);
    expect(await f.until(async () => (await saved(f))!.removed ?? [], removed => removed.length === 2)).toEqual(["feed", "goals"]);
    await page.getByTestId("toast-info").filter({ hasText: "动态" }).last().getByRole("button", { name: "撤销" }).tap();
    expect(await f.until(async () => (await saved(f))!.removed ?? [], removed => removed.length === 1)).toEqual(["goals"]);
    expect(await rows(page)).toEqual(all.filter(name => name !== "目标"));
    await page.getByTestId("toast-info").filter({ hasText: "目标" }).last().getByRole("button", { name: "撤销" }).tap();
    expect(await f.until(async () => (await saved(f))!.removed ?? [], removed => !removed.length)).toEqual([]);
    expect(await rows(page)).toEqual(all);

    // A Space's tab goes; the Space stays in the Library, and Undo puts the tab back.
    await finger(page, await middle(page, `app-row-space-${trip}`), can);
    await f.until(async () => (await rows(page)).includes("Trip"), left => !left);
    expect(await f.until(() => places(f), ([main, side]) => !main!.length && !side!.length)).toEqual([[], []]);
    expect((await f.json<{ spaces: { name: string }[] }>("/api/spaces?limit=60")).spaces.map(item => item.name)).toEqual(["Trip"]);
    const spaceNote = page.getByTestId("toast-info").last();
    expect(await spaceNote.innerText()).toContain("还在资料库里");
    await spaceNote.getByRole("button", { name: "撤销" }).tap();
    await f.until(async () => (await rows(page)).includes("Trip"), back => back);
    expect(await f.until(() => places(f), ([, side]) => side!.length === 1)).toEqual([[], ["Trip"]]);
    expect(await rows(page)).toEqual(all);
  }, gates);
}, 120_000);

test("TAB-03 on a computer an icon of the rail that is held, or drawn away, comes loose and the trash can stands below; dropped there it is gone, dropped elsewhere it goes back, a plain click still opens the page, and pages that stay show no trash can", async () => {
  await fixture(async f => {
    const trip = await space(f, "Trip", "main");
    const page = await f.open(f.mac, 1280);
    await page.getByTestId("desktop-rail").waitFor();
    const before = await rail(page);
    expect(before).toEqual(["Chat", "Feed", "Ideas", "Goals", "Trip", "Computer", "Connectors", "Library"].sort((a, b) => before.indexOf(a) - before.indexOf(b)));
    const at = (id: string) => middle(page, `desktop-${id}`);
    // Held still.
    let from = await at("goals");
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    expect(await f.until(() => shown(page), there => there)).toBe(true);
    const can = await middle(page, "app-trash"), menu = await page.getByTestId("desktop-rail").boundingBox();
    expect(can.x).toBeLessThan(78);
    expect(can.y).toBeGreaterThan(menu!.height - 80);
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect([await shown(page), new URL(page.url()).hash]).toEqual([false, "#/main"]);
    // Those that stay.
    for (const id of ["computer", "library", "connectors", "chat"]) {
      from = await at(id);
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      await page.mouse.move(from.x + 3, from.y + 30, { steps: 5 });
      await page.waitForTimeout(700);
      expect([id, await shown(page)]).toEqual([id, false]);
      await page.mouse.move(from.x, from.y); await page.keyboard.press("Escape"); await page.mouse.up();
      await page.goto(`${f.origin}/#/main`);
    }
    // Drawn away and let go elsewhere: back where it was, and the page didn't open.
    from = await at("goals");
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 200, from.y + 60, { steps: 8 });
    expect(await f.until(() => shown(page), there => there)).toBe(true);
    await shot(page, "trash-rail");
    await page.mouse.up();
    await page.waitForTimeout(350);
    expect([await rail(page), new URL(page.url()).hash, await saved(f)]).toEqual([before, "#/main", null]);
    // A view can decline pointer capture. Both movement and release still reach the rail outside its bounds.
    const goal = page.getByTestId("desktop-goals");
    await goal.evaluate(link => { link.setPointerCapture = () => { throw new DOMException("No capture", "NotFoundError"); }; });
    from = await at("goals");
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 200, from.y + 45);
    const loose = page.locator(".rail-loose");
    await loose.waitFor({ state: "attached", timeout: 2_000 });
    const center = await loose.evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
    expect(Math.abs(center.x - from.x - 200)).toBeLessThan(2);
    expect(Math.abs(center.y - from.y - 45)).toBeLessThan(2);
    await page.mouse.up();
    await loose.waitFor({ state: "detached", timeout: 2_000 });
    await goal.evaluate(link => { Reflect.deleteProperty(link, "setPointerCapture"); });
    expect([await shown(page), await rail(page), await saved(f)]).toEqual([false, before, null]);
    // A quick flick that has left the icon at once, let go before it was held: nothing stays loose.
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 300, from.y + 10); await page.mouse.up();
    await page.waitForTimeout(700);
    expect([await page.locator(".rail-loose").count(), await shown(page), await rail(page), new URL(page.url()).hash]).toEqual([0, false, before, "#/main"]);
    // Let go and taken again at once, it follows as before and is let go for good.
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 120, from.y, { steps: 4 }); await page.mouse.up();
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.waitForTimeout(60);
    await page.mouse.move(from.x + 90, from.y + 20, { steps: 4 }); await page.waitForTimeout(400);
    await page.mouse.move(from.x + 160, from.y + 20, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(350);
    expect([await page.locator(".rail-loose").count(), await shown(page), await rail(page), await saved(f)]).toEqual([0, false, before, null]);
    // A click is a click.
    await page.getByTestId("desktop-goals").click();
    expect(await f.until(async () => new URL(page.url()).hash, hash => hash === "#/goals")).toBe("#/goals");
    // Dropped on it while it is open: its tab is gone and Main chat is shown.
    from = await at("goals");
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(can.x, can.y, { steps: 12 });
    expect(await page.getByTestId("app-trash").getAttribute("data-over")).toBe("");
    await shot(page, "trash-rail-over");
    await page.mouse.up();
    await f.until(async () => (await rail(page)).includes("Goals"), left => !left);
    expect([await rail(page), await f.until(async () => (await saved(f))?.removed, removed => !!removed?.length)]).toEqual([before.filter(name => name !== "Goals"), ["goals"]]);
    expect(await f.until(async () => new URL(page.url()).hash, hash => hash === "#/main")).toBe("#/main");
    expect(await page.getByTestId("toast-info").last().innerText()).toContain("Goals is off the sidebar");
    await shot(page, "trash-rail-gone");
    // The Space, and Escape on the way.
    from = await at(`space-${trip}`);
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(can.x, can.y, { steps: 12 });
    await page.keyboard.press("Escape"); await page.mouse.up();
    await page.waitForTimeout(350);
    expect((await rail(page)).includes("Trip")).toBe(true);
    // In one jump, faster than any frame.
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(can.x, can.y); await page.mouse.up();
    expect(await f.until(async () => (await rail(page)).includes("Trip"), left => !left)).toBe(false);
    expect(await f.until(() => places(f), ([main, side]) => !main!.length && !side!.length)).toEqual([[], []]);
    // What was removed isn't there after a reload either.
    await page.reload();
    await page.getByTestId("desktop-rail").waitFor();
    expect(await rail(page)).toEqual(before.filter(name => name !== "Goals" && name !== "Trip"));
  }, gates);
}, 120_000);

test("TAB-04 without a drag: the menu of a tab offers it for the same tabs only, and Settings › General puts Feed, Ideas and Goals back, on every device; a removed page still opens by its address", async () => {
  await fixture(async f => {
    const trip = await space(f, "Trip", "main");
    const page = await f.open(f.mac, 1280);
    await page.getByTestId("desktop-rail").waitFor();
    for (const [id, can] of [["computer", false], ["library", false], ["connectors", false], [`space-${trip}`, true], ["ideas", true]] as const) {
      await page.getByTestId(`desktop-${id}`).click({ button: "right" });
      await page.getByRole("menuitem").first().waitFor();
      expect([id, await page.getByTestId("app-remove").count()]).toEqual([id, can ? 1 : 0]);
      if (id !== "ideas") await page.keyboard.press("Escape");
    }
    expect(await page.getByTestId("app-remove").innerText()).toBe("Remove from the sidebar");
    await page.getByTestId("app-remove").click();
    await f.until(async () => (await rail(page)).includes("Ideas"), left => !left);
    await page.goto(`${f.origin}/#/ideas`);
    await page.locator(".muse-discovery-page").waitFor();
    await page.goto(`${f.origin}/#/settings/general`);
    const group = page.getByTestId("settings-tabs");
    await group.waitFor();
    expect(await group.locator('[role="switch"], input[type="checkbox"]').evaluateAll(list => list.map(item => [item.getAttribute("aria-label") ?? (item as HTMLInputElement).labels?.[0]?.innerText.trim(), (item as HTMLInputElement).checked])))
      .toEqual([["Feed", true], ["Ideas", false], ["Goals", true]]);
    await shot(page, "trash-settings");
    await group.getByRole("switch", { name: "Ideas" }).or(group.getByRole("checkbox", { name: "Ideas" })).click();
    await f.until(async () => (await rail(page)).includes("Ideas"), back => back);
    expect(await f.until(async () => (await saved(f))!.removed ?? [], removed => !removed.length)).toEqual([]);
    await group.getByRole("switch", { name: "Goals" }).or(group.getByRole("checkbox", { name: "Goals" })).click();
    await f.until(async () => (await rail(page)).includes("Goals"), left => !left);
    expect(await f.until(async () => (await saved(f))!.removed, removed => !!removed?.length)).toEqual(["goals"]);
    // Tabs are full meanwhile: put back, it is the first of the others. And a move of another says nothing of what was removed.
    await page.getByRole("button", { name: "Close" }).first().click();
    await page.goto(`${f.origin}/#/main`);
    await page.getByTestId("desktop-library").click({ button: "right" });
    await page.getByTestId("app-move-tabs").click();
    expect(await f.until(async () => await saved(f), now => now!.tabs.length === 4)).toEqual({ tabs: ["feed", "computer", "ideas", "library"], others: [`space:${trip}`, "connectors"], removed: ["goals"] });
    await page.goto(`${f.origin}/#/settings/general`);
    await group.getByRole("switch", { name: "Goals" }).or(group.getByRole("checkbox", { name: "Goals" })).click();
    expect(await f.until(async () => await saved(f), now => !now!.removed?.length)).toEqual({ tabs: ["feed", "computer", "ideas", "library"], others: ["goals", `space:${trip}`, "connectors"] });
  }, gates);
}, 90_000);

test("TAB-05 a removed Feed isn't refreshed by itself any more, Ideas still are; put back, Feed goes on", async () => {
  await fixture(async f => {
    await useModel(f);
    const others = ["computer", "connectors", "library"], generation = async (kind: string) => (await f.json<{ generation: { id: string } | null }>(`/api/${kind}`)).generation;
    expect((await put(f, { tabs: ["ideas", "goals"], others, removed: ["feed"] })).status).toBe(200);
    const chat = await newChat(f);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Which day is it?" });
    expect(await f.until(() => generation("ideas"), value => value !== null)).not.toBeNull();
    await Bun.sleep(1_200);
    expect(await generation("feed")).toBeNull();
    expect((await put(f, { tabs: ["feed", "ideas", "goals"], others, removed: [] })).status).toBe(200);
    expect(await f.until(() => generation("feed"), value => value !== null)).not.toBeNull();
  }, { ...gates, OPENOX_DISCOVERY_AUTO_MS: "150" }, { browser: false });
}, 60_000);

test("TAB-06 with the gate off nothing can be removed: no trash can, no menu item, no group in Settings, and the Host takes no such list", async () => {
  await fixture(async f => {
    expect((await put(f, { tabs: ["ideas"], others: ["goals", "computer", "connectors", "library"], removed: ["feed"] })).status).toBe(400);
    const page = await f.open(f.mac, 1280);
    await page.getByTestId("desktop-rail").waitFor();
    const from = await middle(page, "desktop-feed");
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.waitForTimeout(520);
    expect(await page.getByTestId("app-trash").count()).toBe(0);
    await page.mouse.up();
    await page.goto(`${f.origin}/#/main`);
    await page.getByTestId("desktop-feed").click({ button: "right" });
    await page.getByRole("menuitem").first().waitFor();
    expect(await page.getByTestId("app-remove").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.goto(`${f.origin}/#/settings/general`);
    await page.getByTestId("settings-body").waitFor();
    expect(await page.getByTestId("settings-tabs").count()).toBe(0);
  }, { ...gates, OPENOX_TAB_REMOVAL: "0" });
}, 60_000);

test.if(process.platform === "darwin")("TAB-07, TAB-08 in the Mac's own window: only Feed, Ideas, Goals and a Space show the trash can; Undo and General restore tabs, Escape cancels, and a small drag still moves a tab", async () => {
  const work = await mkdtemp(join(tmpdir(), "tab-removal-"));
  try {
    const app = await macWorkspaceCaller(work, "workspace-tabs");
    const native = { ...gates, OPENOX_NATIVE_APPS: "1", OPENOX_CHAT_SETTINGS: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1" };
    const run = async (f: Fixture, removable: boolean) => {
      await useModel(f);
      await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! });
      const trip = `space:${await space(f, "Trip", "sidebar")}`;
      for (const kept of ["hosts.json", "data"]) await rm(join(work, kept), { recursive: true, force: true });
      await writeFile(join(work, "launch.json"), JSON.stringify({ dataDirectory: join(work, "data"), port: Number(new URL(f.origin).port), name: "This Mac", environment: {} }));
      const views = Bun.spawn([app, "-OpenOxAutomation", "YES", "-EphemeralWorkspace", "YES", "-StateDirectory", work, "-LocalHostHome", work, "-localHostAutoStart", "NO", "-AppleLanguages", "(en)"],
        { cwd: work, stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.mac, trip, removable, shots })]), stdout: "pipe", stderr: "inherit", timeout: 120_000 });
      const said = await new Response(views.stdout).text();
      expect(await views.exited).toBe(0);
      return { trip, facts: JSON.parse(said.trim().split("\n").at(-1)!) };
    };
    const tabs = ["feed", "ideas", "goals", "computer"], held = { computer: "-", connectors: "-", library: "-" };
    await fixture(async f => {
      const { trip, facts } = await run(f, true), before = { tabs, others: ["connectors", "library", trip], removed: [] };
      expect(facts.held).toEqual({ ...held, feed: "there", ideas: "there", goals: "there", space: "there" });
      expect(facts.pages).toEqual({ held: "main", gone: "main" });
      expect(facts.trash).toEqual(["-", "there", "-", "over"]);
      expect(facts.left).toBe(true);
      expect(facts.orders).toEqual({ before, held: before, elsewhere: before, escaped: before, gone: { tabs: ["feed", "ideas", "computer"], others: before.others, removed: ["goals"] }, back: { ...before, tabs: ["ideas", "goals", "feed", "computer"] },
        space: { ...before, others: ["connectors", "library"] }, spaceBack: { ...before, others: ["library", trip, "connectors"] }, moved: { ...before, tabs: ["ideas", "feed", "goals", "computer"], others: ["library", trip, "connectors"] },
        hidden: { tabs: ["feed", "goals", "computer"], others: ["library", trip, "connectors"], removed: ["ideas"] },
        restored: { tabs: ["feed", "goals", "computer", "ideas"], others: ["library", trip, "connectors"], removed: [] } });
      expect(facts.notes).toEqual({ page: "Goals is off the sidebar. Settings › General puts it back.", space: "Trip is off the sidebar. It’s still in the Library." });
      expect((await f.json<{ spaces: { name: string }[] }>("/api/spaces?limit=60")).spaces.map(item => item.name)).toEqual(["Trip"]);
    }, native, { browser: false });
    await fixture(async f => {
      const { trip, facts } = await run(f, false), before = { tabs, others: ["connectors", "library", trip], removed: [] };
      expect(facts).toEqual({ held: { ...held, feed: "-", ideas: "-", goals: "-", space: "-" }, pages: { held: "main" }, trash: ["-"], left: false, orders: { before, held: before }, notes: {} });
    }, { ...native, OPENOX_TAB_REMOVAL: "0" }, { browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 300_000);

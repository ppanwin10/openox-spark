import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";

// Decision 0096 (CR-20, CR-21): Settings › Connectors shows the folders on this Mac, and with OPENOX_CODING_WORK it says where the agent may run commands.
// The Mac browser at 1280 in English (light) and at 390 in Chinese (dark); with the gate off the page is as it was.
const text = (page: Page, id: string) => page.getByTestId(id).innerText();
/** Nothing in the Folders section reaches past the screen's edge (the Featured cards above it scroll sideways by design). */
const fits = (page: Page) => page.locator("[data-testid=connector-folders]").evaluate(section =>
  [...section.querySelectorAll<HTMLElement>("*")].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5).length === 0 && section.scrollWidth <= section.clientWidth);

async function withFolders(work: (f: Fixture, home: string) => Promise<void>, extra: Record<string, string>) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "ox-code-page-")));
  await mkdir(join(home, "Project"), { recursive: true }); await mkdir(join(home, "Docs"));
  try {
    await fixture(async f => {
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      expect((await f.api("/api/folders", "POST", { path: "~/Docs", access: "readOnly" })).status).toBe(201);
      await work(f, home);
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", ...extra });
  } finally { await rm(home, { recursive: true, force: true }); }
}
const open = (f: Fixture, width: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean }) => f.open(f.mac, width, { ...options, hash: "#/settings/services" });
const row = (page: Page, folder: string) => page.locator(`[data-testid=folder-row][data-folder=${folder}]`);

test("TRC-12 where commands that only look and everyday work run without a card, the folder page says so, in both languages", async () => {
  await withFolders(async f => {
    for (const [language, note, hint] of [["en", "It asks before one that deletes something or that it can’t judge", "Read and edit: it can also save new files here and run commands here (it asks before it deletes)"], ["zh", "会删除内容或看不出会做什么的命令，运行前会先问你", "可读可编辑：还可以把新文件存到这里，并在这里运行命令（删除前会先问你）"]] as const) {
      const page = await open(f, 1280, { language });
      await page.getByTestId("folders-settings").waitFor();
      expect(await text(page, "folders-commands-note")).toContain(note);
      await page.getByTestId("folder-add").click();
      await page.locator("[data-testid=folder-entry]").first().waitFor();
      expect(await page.locator("label.folder-access").nth(1).innerText()).toBe(hint);
      await page.context().close();
    }
  }, { OPENOX_CODING_WORK: "1", OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_TRUST: "1" });
}, 60_000);

test("CR-20 with the coding gate on, Settings says the agent may run commands, in which folders, and the picker says it too; in both languages", async () => {
  await withFolders(async f => {
    const page = await open(f, 1280, {});
    await page.getByTestId("folders-settings").waitFor();
    expect(await text(page, "folders-commands-note")).toContain("your agent can also run commands (tests, builds, git)");
    expect(await text(page, "folders-commands-note")).toContain("asks before each one and shows you the whole command");
    expect(await row(page, "Project").innerText()).toContain("Read and edit · Can run commands");
    expect(await row(page, "Docs").innerText()).not.toContain("Can run commands");
    await page.getByTestId("folder-add").click();
    await page.getByTestId("folder-picker").waitFor();
    await page.locator("[data-testid=folder-entry]").first().waitFor();
    expect(await page.locator("label.folder-access").nth(1).innerText()).toBe("Read and edit: it can also save new files here and run commands here (it asks first)");
    expect(await page.locator("label.folder-access").nth(0).innerText()).toBe("Read only: your agent can read files here");
    await shot(page, "coding-folders-picker-en-1280");
    await page.keyboard.press("Escape");
    await shot(page, "coding-folders-en-1280");
    expect(await unnamed(page, "[data-testid=folders-settings]")).toEqual([]);
    expect(await fits(page)).toBe(true);
    // Changing a folder to read only takes the commands away at once.
    await row(page, "Project").getByTestId("folder-menu").click();
    await page.getByTestId("folder-read-only").click();
    await page.waitForFunction(() => !document.querySelector("[data-testid=folder-row][data-folder=Project]")?.textContent?.includes("Can run commands"));
    expect((await f.json<any>("/api/folders")).folders.find((folder: any) => folder.id === "Project")).toMatchObject({ commands: false });
    const compact = await open(f, 390, { language: "zh", dark: true, touch: true });
    await compact.getByTestId("folders-settings").waitFor();
    expect(await text(compact, "folders-commands-note")).toContain("助手还可以运行命令（测试、构建、git）");
    expect(await row(compact, "Docs").innerText()).not.toContain("可运行命令");
    await row(compact, "Project").getByTestId("folder-menu").click();
    await compact.getByTestId("folder-read-write").click();
    await compact.waitForFunction(() => document.querySelector("[data-testid=folder-row][data-folder=Project]")?.textContent?.includes("可运行命令"));
    await compact.getByTestId("folder-add").click();
    await compact.getByTestId("folder-picker").waitFor();
    await compact.locator("[data-testid=folder-entry]").first().waitFor();
    expect(await compact.locator("label.folder-access").nth(1).innerText()).toContain("并在这里运行命令（运行前会先问你）");
    await shot(compact, "coding-folders-picker-zh-390");
    await compact.keyboard.press("Escape");
    await shot(compact, "coding-folders-zh-390");
    expect(await unnamed(compact, "[data-testid=folders-settings]")).toEqual([]);
    expect(await fits(compact)).toBe(true);
  }, { OPENOX_CODING_WORK: "1" });
}, 180_000);

test("CR-21 with the coding gate off the Folders page and its picker say nothing about commands", async () => {
  await withFolders(async f => {
    const page = await open(f, 1280, {});
    await page.getByTestId("folders-settings").waitFor();
    expect(await page.getByTestId("folders-commands-note").count()).toBe(0);
    expect(await row(page, "Project").innerText()).not.toContain("Can run commands");
    expect((await f.json<any>("/api/folders"))).not.toHaveProperty("commands");
    await page.getByTestId("folder-add").click();
    await page.getByTestId("folder-picker").waitFor();
    expect(await page.locator("label.folder-access").nth(1).innerText()).toBe("Read and edit: it can also save new files here");
  }, { OPENOX_CODING_WORK: "0" });
}, 120_000);

test("CW-16 the page that lets the agent run commands names every device paired with this computer, in both languages, and a revoked device goes from it; with the gate off nothing is said", async () => {
  await withFolders(async f => {
    const listed = async () => (await f.json<{ devices: { id: string; name: string; kind: string }[] }>("/api/devices")).devices;
    const paired = (await listed()).filter(device => device.kind !== "local").map(device => device.name);
    const local = (await listed()).find(device => device.kind === "local")!;
    expect(paired).toContain("QA phone");
    const page = await open(f, 1280, {});
    await page.getByTestId("folders-commands-devices").waitFor();
    const said = await text(page, "folders-commands-devices");
    expect(said).toMatch(/^Every device paired with this computer can ask your agent to run commands in these folders: /);
    for (const name of paired) expect(said).toContain(name);
    // The computer itself is not a device paired with it.
    expect(said).not.toContain(local.name);
    await shot(page, "cw-16-devices-en-1280");
    expect(await fits(page)).toBe(true);
    const compact = await open(f, 390, { language: "zh", dark: true, touch: true });
    await compact.getByTestId("folders-commands-devices").waitFor();
    const zh = await text(compact, "folders-commands-devices");
    expect(zh).toMatch(/^与这台电脑配对的每台设备（.+）都可以让助手在这些文件夹里运行命令。$/);
    for (const name of paired) expect(zh).toContain(name);
    expect(zh).not.toContain("这台 Mac");
    expect(zh).not.toMatch(/[A-Za-z]和|和[A-Za-z]/);
    await compact.getByTestId("folders-commands-devices").scrollIntoViewIfNeeded();
    await shot(compact, "cw-16-devices-zh-390");
    expect(await fits(compact)).toBe(true);
    // A device that is revoked is no longer named.
    const phone = (await listed()).find(device => device.name === "QA phone")!;
    expect((await f.api(`/api/devices/${phone.id}`, "DELETE")).status).toBeLessThan(300);
    const again = await open(f, 1280, {});
    await again.getByTestId("folders-commands-devices").waitFor();
    expect(await text(again, "folders-commands-devices")).not.toContain("QA phone");
    // With nothing paired but the Host's own entry, no one is named and no sentence is drawn.
    const alone = await open(f, 1280, {});
    await alone.route("**/api/devices", route => route.fulfill({ json: { devices: [local] } }));
    await alone.reload();
    await alone.getByTestId("folders-commands-note").waitFor();
    expect(await alone.getByTestId("folders-commands-devices").count()).toBe(0);
  }, { OPENOX_CODING_WORK: "1" });
  await withFolders(async f => {
    const page = await open(f, 1280, {});
    await page.getByTestId("folders-settings").waitFor();
    expect(await page.getByTestId("folders-commands-devices").count()).toBe(0);
  }, {});
}, 180_000);

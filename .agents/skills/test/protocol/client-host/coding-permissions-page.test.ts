import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";

// Decision 0112 (CX-P1): Settings › Permissions › Manage › Coding, on the Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark). What the Host answers and enforces is proved
// in coding.test.ts (CR-41).
const words = {
  en: { group: "Coding", run: "Run a command in a shared folder", start: "Start a project in a shared folder", allow: "Allow", ask: "Ask", custom: "Custom", permissions: "Permissions", pastChats: "Past chats",
    note: "In chats you start, Juniper can run commands and start projects in a folder you shared with Read and edit, in a sandbox that can only change that folder. A scheduled task can't use either, and neither can a chat away from home." },
  zh: { group: "写代码", run: "在共享文件夹中运行命令", start: "在共享文件夹中新建项目", allow: "允许", ask: "询问", custom: "自定义", permissions: "权限", pastChats: "过往对话",
    note: "在你发起的对话里，Juniper 可以在你以“读取和编辑”共享的文件夹里运行命令、新建项目，沙盒只能改动那个文件夹。定时任务不能使用其中任何一项，你不在家时的对话也不能。" },
} as const;
const run = "permission-policy-ox.code.run", start = "permission-policy-ox.code.start";
const policyOf = async (f: Fixture, id: string) => (await f.json<any>("/api/permissions/@muse")).objects.coding[0].actions.find((action: { id: string }) => action.id === id).policy as string | null;
const fits = (page: Page) => page.evaluate(() => {
  const root = document.querySelector<HTMLElement>('[data-testid="permission-page"]')!;
  const outside = [...root.querySelectorAll<HTMLElement>("*")].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5);
  return document.documentElement.scrollWidth <= innerWidth && outside.length === 0;
});
const named = async (f: Fixture) => {
  const { agent } = await f.json<{ agent: { revision: number } }>("/api/identity");
  expect((await f.api("/api/identity", "PATCH", { expectedRevision: agent.revision, name: "Juniper" })).status).toBe(200);
};
const groupIds = (page: Page) => page.getByTestId("permission-objects").locator(".permission-drill").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));

test("CX-P1 Settings › Permissions › Manage › Coding: the group with its two rows, their pickers, Reset and the note, on the Mac at 1280 and a paired phone at 390; none without coding work", async () => {
  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: "#/settings/permissions" });
    await page.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
    expect(await groupIds(page)).not.toContain("permission-group-coding");
    expect(await page.getByTestId("permission-page").innerText()).not.toContain(words.en.group);
    await page.context().close();
  });
  await fixture(async f => {
    await named(f);
    for (const [who, cookie, width, language, dark] of [["mac", f.mac, 1280, "en", false], ["phone", f.phone, 390, "zh", true]] as const) {
      const say = words[language], name = `cx-p1-${who}-${language}`;
      const page = await f.open(cookie, width, { language, dark, touch: who === "phone", hash: "#/settings/permissions" });
      await page.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
      // Coding comes just before Past chats, which stays last under Manage; the group's one row is counted.
      const ids = await groupIds(page);
      expect(ids.at(-1)).toBe("permission-group-conversations");
      expect(ids.at(-2)).toBe("permission-group-coding");
      expect((await page.getByTestId("permission-group-coding").innerText()).split(/\n+/).map(text => text.trim()).filter(Boolean)).toEqual([say.group, "1"]);
      expect(await fits(page)).toBe(true);
      await shot(page, `${name}-manage`);
      await page.getByTestId("permission-group-coding").click();
      await page.getByTestId(start).waitFor();
      expect(await page.locator("#settings-title:visible").innerText()).toBe(say.group);
      expect(await page.locator('[data-testid="permission-action"] .permission-row-title').allInnerTexts()).toEqual([say.run, say.start]);
      // Commands ask by default; starting a project is Allow with the gate on, as the card's removal says.
      expect((await page.getByTestId(run).innerText()).trim()).toBe(say.ask);
      expect((await page.getByTestId(start).innerText()).trim()).toBe(say.allow);
      expect(await page.getByTestId("permission-page").innerText()).toContain(say.note);
      expect(await fits(page)).toBe(true);
      await shot(page, `${name}-rows`);
      if (who === "phone") {
        // A choice from the paired phone saves on the Host and shows as the person's own; Reset (after a question) puts the defaults back.
        await page.getByTestId(start).click();
        await page.getByTestId("permission-option-ask").click();
        await page.getByTestId(start).filter({ hasText: say.ask }).waitFor({ timeout: 10_000 });
        expect(await policyOf(f, "ox.code.start")).toBe("ask");
        expect(await page.getByTestId("permission-page").innerText()).toContain(say.custom);
        await shot(page, `${name}-asked`);
        await page.getByTestId("permission-reset-object").click();
        await page.getByTestId("dialog-confirm").click();
        await page.getByTestId(start).filter({ hasText: say.allow }).waitFor({ timeout: 10_000 });
        expect(await policyOf(f, "ox.code.start")).toBeNull();
      }
      // Back goes up one level, to Manage.
      await page.locator('[data-testid="settings-back"]:visible').click();
      await page.getByTestId("permission-objects").waitFor();
      expect(await page.locator("#settings-title:visible").innerText()).toBe(say.permissions);
      await page.context().close();
    }
  }, { OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_START_WITHOUT_CARD: "1", OPENOX_RECALL: "1" });
}, 240_000);

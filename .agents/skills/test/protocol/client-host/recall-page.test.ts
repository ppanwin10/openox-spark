import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";

// Decision 0104 (RCL-P2): Settings › Permissions › Manage › Past chats, on the Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark). What the Host answers and enforces is proved
// in recall.test.ts (RCL-14).
const words = {
  en: { group: "Past chats", row: "Search past chats", allow: "Allow", ask: "Ask", custom: "Custom", permissions: "Permissions",
    note: "In chats you start, Juniper can search what was said in your other chats without asking. A scheduled task can use it only if you choose Allow here. Chats marked “Don't use in other chats” are never searched." },
  zh: { group: "过往对话", row: "搜索过往对话", allow: "允许", ask: "询问", custom: "自定义", permissions: "权限",
    note: "在你发起的对话里，Juniper 可以直接搜索你其他对话里说过的内容，不会先问你。定时任务只有在你这里选了“允许”后才能使用。标记为“不在其他对话里参考”的对话不会被搜索。" },
} as const;
const picker = "permission-policy-ox.conversation.search";
const policyOf = async (f: Fixture) => (await f.json<any>("/api/permissions/@muse")).objects.conversations[0].actions[0].policy as string | null;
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

test("RCL-P2 Settings › Permissions › Manage › Past chats: the one row, its picker, Reset and the note, on the Mac at 1280 and a paired phone at 390; none without the gate", async () => {
  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: "#/settings/permissions" });
    await page.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
    expect(await groupIds(page)).not.toContain("permission-group-conversations");
    expect(await page.getByTestId("permission-page").innerText()).not.toContain(words.en.group);
    await page.context().close();
  });
  await fixture(async f => {
    await named(f);
    for (const [who, cookie, width, language, dark] of [["mac", f.mac, 1280, "en", false], ["phone", f.phone, 390, "zh", true]] as const) {
      const say = words[language], name = `rcl-p2-${who}-${language}`;
      const page = await f.open(cookie, width, { language, dark, touch: who === "phone", hash: "#/settings/permissions" });
      await page.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
      // Past chats comes last under Manage, with its one row counted.
      expect((await groupIds(page)).at(-1)).toBe("permission-group-conversations");
      expect((await page.getByTestId("permission-group-conversations").innerText()).split(/\n+/).map(text => text.trim()).filter(Boolean)).toEqual([say.group, "1"]);
      expect(await fits(page)).toBe(true);
      await shot(page, `${name}-manage`);
      await page.getByTestId("permission-group-conversations").click();
      await page.getByTestId(picker).waitFor();
      expect(await page.locator("#settings-title:visible").innerText()).toBe(say.group);
      expect(await page.locator('[data-testid="permission-action"] .permission-row-title').allInnerTexts()).toEqual([say.row]);
      expect((await page.getByTestId(picker).innerText()).trim()).toBe(say.allow);
      expect(await page.getByTestId("permission-page").innerText()).toContain(say.note);
      expect(await fits(page)).toBe(true);
      await shot(page, `${name}-row`);
      if (who === "phone") {
        // A change from the paired phone saves on the Host and shows as the person's own; Reset (after a question) puts the default back.
        await page.getByTestId(picker).click();
        await page.getByTestId("permission-option-ask").click();
        await page.getByTestId(picker).filter({ hasText: say.ask }).waitFor({ timeout: 10_000 });
        expect(await policyOf(f)).toBe("ask");
        expect(await page.getByTestId("permission-action").innerText()).toContain(say.custom);
        await shot(page, `${name}-asked`);
        await page.getByTestId("permission-reset-object").click();
        await page.getByTestId("dialog-confirm").click();
        await page.getByTestId(picker).filter({ hasText: say.allow }).waitFor({ timeout: 10_000 });
        expect(await policyOf(f)).toBeNull();
      }
      // Back goes up one level, to Manage.
      await page.locator('[data-testid="settings-back"]:visible').click();
      await page.getByTestId("permission-objects").waitFor();
      expect(await page.locator("#settings-title:visible").innerText()).toBe(say.permissions);
      await page.context().close();
    }
  }, { OPENOX_RECALL: "1" });
}, 240_000);

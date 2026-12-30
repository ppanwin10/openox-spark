import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./fixtures/one-browser";

// Decision 0061: the overlay kit's shared behaviour, on a bare page built from the web client's own modules (client.ts and app-shell.ts) and its styles.
// The classic pages (no app shell) must behave as before; phones in the app shell get the kit's rules.
const WEB = join(import.meta.dir, "../../../../../apps/linux/web");
let browser: Browser, bundle = "", css = "", folder = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "ox-overlay-kit-"));
  const entry = join(folder, "entry.ts");
  await writeFile(entry, `import { menu, sheet, toast } from ${JSON.stringify(join(WEB, "client.ts"))};
import { plusSheet } from ${JSON.stringify(join(WEB, "app-shell.ts"))};
(window as unknown as { kit: object }).kit = { menu, sheet, toast, plusSheet };`);
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife" });
  if (!built.success) throw new Error(built.logs.map(log => String(log)).join("\n"));
  bundle = await built.outputs[0]!.text();
  css = await readFile(join(WEB, "styles.css"), "utf8");
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(WEB, ".."))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  browser = await oneBrowser(chromium);
}, 60_000);
afterAll(async () => { await browser?.close(); await rm(folder, { recursive: true, force: true }); });

type Kit = { menu: Function; sheet: Function; toast: Function; plusSheet: Function };
/** A page with a message box and two buttons; `shell` marks it as the app shell (with Muse's styles), `classic` as neither. */
async function kitPage(width: number, mode: "classic" | "shell"): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: width < 600 });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
    <textarea id="box"></textarea><button id="more" type="button">More</button><button id="plus" type="button">+</button></body></html>`);
  await page.addStyleTag({ content: css });
  if (mode === "shell") await page.evaluate(() => { document.documentElement.setAttribute("data-muse", ""); document.documentElement.setAttribute("data-app-shell", ""); });
  await page.addScriptTag({ content: bundle });
  return page;
}
const kit = (page: Page) => page.evaluate(() => !!(window as unknown as { kit?: Kit }).kit);

test("Overlay kit gate off: a toast shown in a sheet is still there after the sheet closes (classic pages unchanged)", async () => {
  const page = await kitPage(390, "classic");
  expect(await kit(page)).toBe(true);
  const left = await page.evaluate(() => {
    const { sheet, toast } = (window as unknown as { kit: Kit }).kit;
    const view = sheet({ testID: "s" }) as { close(): void };
    toast("Saved");
    view.close();
    return [...document.querySelectorAll(".toasts")].map(region => region.textContent ?? "").join("|");
  });
  expect(left).toContain("Saved");
  await page.context().close();
});

test("Overlay kit on a phone: a drag down that the sheet's own check turns down (Discard changes? Cancel) puts the sheet back", async () => {
  const page = await kitPage(390, "shell");
  await page.evaluate(() => {
    const { sheet } = (window as unknown as { kit: Kit }).kit;
    (window as unknown as { asked: number }).asked = 0;
    const view = sheet({ testID: "editor", canClose: async () => { (window as unknown as { asked: number }).asked++; return false; } }) as { dialog: HTMLDialogElement };
    view.dialog.append(Object.assign(document.createElement("p"), { textContent: "An editor with unsaved changes" }));
  });
  const editor = page.getByTestId("editor");
  await editor.waitFor();
  await page.waitForTimeout(550);
  const top = (await editor.boundingBox())!.y;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: top + 10 }] });
  for (let step = 1; step <= 6; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 195, y: top + 10 + step * 25 }] }); await page.waitForTimeout(30); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="editor"]')!;
    return { asked: (window as unknown as { asked: number }).asked, open: dialog.open, transform: getComputedStyle(dialog).transform };
  })).toEqual({ asked: 1, open: true, transform: "none" });
  await page.context().close();
});

test("Overlay kit on a phone: after a menu choice that opens nothing, and after a tap outside, the field being typed in has its focus back", async () => {
  const page = await kitPage(390, "shell");
  const open = () => page.evaluate(() => {
    const { menu } = (window as unknown as { kit: Kit }).kit;
    document.getElementById("box")!.focus();
    (window as unknown as { ran: number }).ran = 0;
    menu(document.getElementById("more")!, [{ label: "Copy", testID: "do", run: () => { (window as unknown as { ran: number }).ran++; } }]);
  });
  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  await open();
  expect(await focused()).not.toBe("box");
  await page.getByTestId("do").tap();
  expect([await page.evaluate(() => (window as unknown as { ran: number }).ran), await focused()]).toEqual([1, "box"]);
  await open();
  await page.touchscreen.tap(195, 600);
  await page.getByTestId("menu").waitFor({ state: "detached" });
  expect(await focused()).toBe("box");
  await page.context().close();
});

test("Overlay kit on a phone: a \"+\" choice runs with the keyboard still down (the picker opens first), and closing without a choice brings it back", async () => {
  const page = await kitPage(390, "shell");
  const open = () => page.evaluate(() => {
    const { plusSheet } = (window as unknown as { kit: Kit }).kit;
    const box = document.getElementById("box")!;
    box.focus();
    plusSheet({ tiles: [], rows: [{ label: "Add files", icon: "clip", testID: "plus-files", run: () => {
      (window as unknown as { during: string }).during = document.activeElement?.id || document.activeElement?.tagName || ""; } }],
      field: box, opener: document.getElementById("plus")!, picked() {} });
  });
  await open();
  await page.getByTestId("plus-sheet").waitFor();
  await page.waitForTimeout(550);
  await page.getByTestId("plus-files").tap();
  expect(await page.evaluate(() => (window as unknown as { during: string }).during)).not.toBe("box");
  await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
  await open();
  await page.getByTestId("plus-sheet").waitFor();
  await page.waitForTimeout(550);
  await page.keyboard.press("Escape");
  await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("box");
  await page.context().close();
});

test("Overlay kit: the product panel is the kit's sheet on a phone and stays a side panel with no dim from 700 points (820 in the app shell), closing at once there as before", async () => {
  const shape = async (page: Page) => {
    await page.evaluate(() => { (window as unknown as { panel: object }).panel = (window as unknown as { kit: Kit }).kit.sheet({ testID: "panel", className: "product-panel" }); });
    // Once it has slid in.
    await page.waitForTimeout(600);
    return page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="panel"]')!, rect = dialog.getBoundingClientRect();
    return { left: Math.round(rect.left), right: Math.round(innerWidth - rect.right), bottom: Math.round(innerHeight - rect.bottom), top: Math.round(rect.top),
      dim: getComputedStyle(dialog, "::backdrop").backgroundColor, radius: getComputedStyle(dialog).borderTopLeftRadius };
    });
  };
  const wide = await kitPage(820, "shell");
  await wide.waitForTimeout(100);
  const side = await shape(wide);
  expect({ left: side.left, right: side.right, top: side.top, dim: side.dim }).toEqual({ left: 420, right: 0, top: 0, dim: "rgba(0, 0, 0, 0)" });
  // Beside the chat there's no drag to close: a drag down from its top leaves it where it is.
  const cdp = await wide.context().newCDPSession(wide);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 600, y: 12 }] });
  for (let step = 1; step <= 6; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 600, y: 12 + step * 30 }] }); await wide.waitForTimeout(30); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wide.waitForTimeout(400);
  expect(await wide.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="panel"]');
    return { open: !!dialog?.open, transform: dialog ? getComputedStyle(dialog).transform : "" };
  })).toEqual({ open: true, transform: "none" });
  // Closing: the side panel goes at once, with no dim over the page and no slide (as before the kit); the phone's sheet slides away.
  const close = (page: Page) => page.evaluate(() => {
    (window as unknown as { panel: { close(): void } }).panel.close();
    const dialog = document.querySelector<HTMLElement>('[data-testid="panel"]');
    return { there: !!dialog, closing: !!dialog?.hasAttribute("data-closing") };
  });
  expect(await close(wide)).toEqual({ there: false, closing: false });
  await wide.context().close();
  const phone = await kitPage(390, "shell");
  await phone.waitForTimeout(100);
  const sheetShape = await shape(phone);
  expect({ left: sheetShape.left, right: sheetShape.right, dim: sheetShape.dim, radius: sheetShape.radius }).toEqual({ left: 0, right: 0, dim: "rgba(0, 0, 0, 0.32)", radius: "24px" });
  expect(await close(phone)).toEqual({ there: true, closing: true });
  await phone.getByTestId("panel").waitFor({ state: "detached", timeout: 2_000 });
  await phone.context().close();
});

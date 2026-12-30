import type { Browser, BrowserType } from "../../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./one-browser";

/** Decision 0107 (2b-2b): as they've been through the first run, these tests' pages have said whether to keep a full copy (no: 0081's copy), so the question,
 * like onboarding, doesn't stand in their way when the owner's gates are on. A browser got through this adds the answer to each of its contexts. One that needs
 * its own arguments is started for the test alone. */
export const answered = (type: BrowserType) => ({
  async launch(options: Parameters<BrowserType["launch"]>[0] = {}): Promise<Browser> {
    const browser = Object.keys(options).some(key => key !== "headless") ? await type.launch(options) : await oneBrowser(type);
    const answer = () => { if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); };
    const newContext = async (...given: Parameters<Browser["newContext"]>) => { const context = await browser.newContext(...given); await context.addInitScript(answer); return context; };
    const newPage = async (...given: Parameters<Browser["newPage"]>) => { const page = await browser.newPage(...given); await page.context().addInitScript(answer); return page; };
    return new Proxy(browser, { get(target, key) {
      if (key === "newContext") return newContext;
      if (key === "newPage") return newPage;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    } });
  },
});

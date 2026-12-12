import type { BrowserType } from "../../../../../../apps/linux/node_modules/playwright-core";

/** Decision 0107 (2b-2b): as they've been through the first run, these tests' pages have said whether to keep a full copy (no: 0081's copy), so the question,
 * like onboarding, doesn't stand in their way when the owner's gates are on. A browser launched through this adds the answer to each of its contexts. */
export const answered = (type: BrowserType) => ({
  async launch(...args: Parameters<BrowserType["launch"]>) {
    const browser = await type.launch(...args);
    const answer = () => { if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); };
    const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser);
    browser.newContext = async (...options) => { const context = await newContext(...options); await context.addInitScript(answer); return context; };
    browser.newPage = async (...options) => { const page = await newPage(...options); await page.context().addInitScript(answer); return page; };
    return browser;
  },
});

import { afterAll } from "bun:test";
import type { Browser, BrowserContext, BrowserType } from "../../../../../../apps/linux/node_modules/playwright-core";

/** Every browser that starts leaves about ten Mach ports in macOS's WindowServer for good, and once that is full macOS ends the login session. So a test file has one browser, and each test contexts of its own. */
const running = new Map<string, { browser: Promise<Browser>; users: number }>();
export async function oneBrowser(type: BrowserType): Promise<Browser> {
  const name = type.name(), entry = running.get(name) ?? { browser: type.launch({ headless: true }), users: 0 };
  running.set(name, entry);
  let browser: Browser;
  try { browser = await entry.browser; } catch (error) { running.delete(name); throw error; }
  if (!browser.isConnected()) { running.delete(name); return oneBrowser(type); }
  entry.users++;
  const own: BrowserContext[] = [];
  let open = true;
  // Closing it closes what this test has opened, and with the last test of several at once whatever else is left.
  const close = async () => { if (!open) return; open = false; entry.users--; await Promise.all((entry.users ? own : browser.contexts()).map(context => context.close().catch(() => {}))); };
  const opens = async (options?: Parameters<Browser["newContext"]>[0]) => { const context = await browser.newContext(options); own.push(context); return context; };
  const newPage = async (options?: Parameters<Browser["newPage"]>[0]) => await (await opens(options)).newPage();
  return new Proxy(browser, { get(target, key) {
    if (key === "close") return close;
    if (key === "newContext") return opens;
    if (key === "newPage") return newPage;
    const value = Reflect.get(target, key, target) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
afterAll(async () => { for (const { browser } of running.values()) await (await browser.catch(() => undefined))?.close(); running.clear(); });

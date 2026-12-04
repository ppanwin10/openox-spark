import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";

// Decision 0060 (CR-01/02): the Host names its web build in the page and on every API answer, and an open page reloads into a newer one at a safe moment.
const keys = ["OPENOX_CLIENT_REFRESH", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_LOCAL_HOST_ENTRY"] as const;
const saved = keys.map(key => process.env[key]);
afterAll(() => keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; }));

async function fixture(refresh: boolean, work: (fixture: { origin: string; cookie: string }) => Promise<void>) {
  for (const key of keys) process.env[key] = "1";
  if (!refresh) delete process.env.OPENOX_CLIENT_REFRESH;
  const data = await mkdtemp(join(tmpdir(), "ox-client-refresh-"));
  const host = await Host.open({ data, hostID: "Refresh fixture", version: "fixture", quiet: true });
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  host.localWorkspaceOrigin = origin;
  try {
    const entry = await fetch(`${origin}/api/local-workspace`, { method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" }) });
    await work({ origin, cookie: entry.headers.get("set-cookie")!.split(";")[0]! });
  } finally {
    server.stop(true);
    await host.close();
    await rm(data, { recursive: true, force: true });
  }
}

const named = (html: string) => /<meta name="openox-web" content="([0-9a-f]{16})">/.exec(html)?.[1];

test("Client refresh CR-01 without the gate the page and API answers name no build; with it both name the same one", async () => {
  await fixture(false, async ({ origin }) => {
    expect(named(await (await fetch(`${origin}/`)).text())).toBeUndefined();
    expect((await fetch(`${origin}/api/health`)).headers.get("x-openox-web")).toBeNull();
  });
  await fixture(true, async ({ origin }) => {
    const build = named(await (await fetch(`${origin}/`)).text());
    expect(build).toMatch(/^[0-9a-f]{16}$/);
    expect(named(await (await fetch(`${origin}/index.html`)).text())).toBe(build);
    expect((await fetch(`${origin}/api/health`)).headers.get("x-openox-web")).toBe(build);
  });
}, 60_000);

test("Client refresh CR-02 a page told of a newer build reloads at once when nothing is in progress, to the same place and only once; with a draft it waits until the draft is gone", async () => {
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    await fixture(true, async ({ origin, cookie }) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", hasTouch: true, isMobile: true });
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      const page = await context.newPage();
      await page.goto(`${origin}/#/main`); await page.reload();
      const start = page.getByTestId("onboarding-start");
      if (await start.waitFor({ timeout: 3_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
      const box = page.locator("textarea").first();
      await box.waitFor();
      let loads = 0;
      page.on("load", () => { loads++; });
      // From now on the Host names another build: it was updated while the page was open.
      let newer = "1111222233334444";
      // (Not the event stream, which never ends.)
      await page.route(url => url.pathname.startsWith("/api/") && url.pathname !== "/api/events", async route => {
        try {
          const response = await route.fetch();
          await route.fulfill({ response, headers: { ...response.headers(), "x-openox-web": newer } });
        } catch {}
      });
      const marked = () => page.evaluate(() => (window as unknown as { marked?: boolean }).marked === true);
      const mark = () => page.evaluate(() => { (window as unknown as { marked?: boolean }).marked = true; });
      const visible = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      // A draft in the message box: nothing reloads, even as answers name the newer build.
      await box.fill("A draft I haven't sent");
      await mark();
      await visible();
      await page.waitForTimeout(1_500);
      expect([await marked(), loads]).toEqual([true, 0]);
      // The draft goes: the next look reloads the page, to the same place.
      await box.fill("");
      const route = await page.evaluate(() => location.hash);
      await visible();
      await page.waitForEvent("load", { timeout: 10_000 });
      await box.waitFor();
      expect(await marked()).toBe(false);
      expect(await page.evaluate(() => location.hash)).toBe(route);
      // The same newer build again: no second reload (no loop, even if the page still doesn't match).
      await mark();
      await visible();
      await page.waitForTimeout(1_500);
      expect([await marked(), loads]).toEqual([true, 1]);
      // Another update: reloads again.
      newer = "5555666677778888";
      await visible();
      await page.waitForEvent("load", { timeout: 10_000 });
      expect(loads).toBe(2);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    });
  } finally { await browser.close(); }
}, 120_000);

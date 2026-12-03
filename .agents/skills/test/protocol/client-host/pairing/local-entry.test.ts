import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../../apps/linux/src/host";
import { startServer } from "../../../../../../apps/linux/src/server";
import { startHostConsole } from "../../../../../../apps/linux/scripts/mac-host-console";
import { ROOT } from "../../../../../lib";

// Decision 0042: the Host machine has one fixed, non-revocable entry; its browsers sign in as sessions under it,
// always through proof from the owner's OS session (console, Host start, or a link the Host opens itself).
async function fixture(flag: boolean, body: (context: { host: Host; origin: string; control: Awaited<ReturnType<typeof startHostConsole>>; opened: string[] }) => Promise<void>) {
  const previous = process.env.OPENOX_LOCAL_HOST_ENTRY;
  if (flag) process.env.OPENOX_LOCAL_HOST_ENTRY = "1"; else delete process.env.OPENOX_LOCAL_HOST_ENTRY;
  const data = await mkdtemp(join(tmpdir(), "ox-local-entry-"));
  const host = await Host.open({ data, hostID: "Local entry fixture", version: "fixture", quiet: true });
  const opened: string[] = [];
  host.openURL = async url => { opened.push(url); };
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  const control = await startHostConsole(host, origin, new Date(Date.now() + 86400000).toISOString());
  try { await body({ host, origin, control, opened }); }
  finally {
    if (host.localWorkspaceOrigin) await control.close();
    await server.stop(true); await host.close(); await rm(data, { recursive: true, force: true });
    if (previous === undefined) delete process.env.OPENOX_LOCAL_HOST_ENTRY; else process.env.OPENOX_LOCAL_HOST_ENTRY = previous;
  }
}

async function consoleSession(control: Awaited<ReturnType<typeof startHostConsole>>) {
  const controlOrigin = new URL(control.url).origin;
  const claim = new URLSearchParams(new URL(control.link().url).hash.slice(1)).get("claim");
  const claimed = await fetch(`${control.url}api/claim`, { method: "POST", headers: { origin: controlOrigin, "content-type": "application/json" }, body: JSON.stringify({ claim }) });
  const cookie = claimed.headers.get("set-cookie")!.split(";")[0]!;
  const { csrf } = await (await fetch(`${control.url}api/state`, { headers: { cookie } })).json() as { csrf: string };
  return {
    cookie, csrf, controlOrigin,
    grant: async () => new URL((await fetch(`${control.url}api/workspace`, { method: "POST", redirect: "manual",
      headers: { cookie, origin: controlOrigin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf }) })).headers.get("location")!).hash.slice("#/local-workspace/".length),
    action: (path: string, method: string) => fetch(`${control.url}api/${path}`, { method, headers: { cookie, origin: controlOrigin, "x-ox-control": csrf } }),
  };
}

const enter = (origin: string, grant: string, cookie?: string) => fetch(`${origin}/api/local-workspace`, { method: "POST",
  headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ grant, name: "Safari" }) });
const session = async (origin: string, cookie?: string) => await (await fetch(`${origin}/api/session`, { headers: cookie ? { cookie } : {} })).json() as
  { paired: boolean; device: { id: string; kind: string } | null; localEntry?: boolean };

test("LE-01 with the local entry flag the Host machine is listed as one fixed entry; its browsers sign in under it, sign out alone, and it can't be removed", async () => {
  await fixture(true, async ({ host, origin, control }) => {
    const listed = await host.devices.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ kind: "local" });
    const local = listed[0]!.id, operator = await consoleSession(control);
    const first = await enter(origin, await operator.grant());
    expect(first.status).toBe(201);
    const safari = first.headers.get("set-cookie")!.split(";")[0]!;
    const second = await enter(origin, await operator.grant());
    expect(second.status).toBe(201);
    const chrome = second.headers.get("set-cookie")!.split(";")[0]!;
    expect(safari).not.toBe(chrome);
    for (const cookie of [safari, chrome]) expect(await session(origin, cookie)).toMatchObject({ paired: true, device: { id: local, kind: "local" } });
    // No extra device per browser.
    expect((await host.devices.list()).map(device => device.id)).toEqual([local]);
    // It can't be removed: not by the console, not from a paired device, not directly.
    expect((await operator.action(`devices/${local}`, "DELETE")).status).toBe(409);
    expect((await fetch(`${origin}/api/devices/${local}`, { method: "DELETE", headers: { origin, cookie: safari } })).status).toBe(409);
    expect(await host.devices.revoke(local)).toBe(false);
    // Signing out one browser ends only that browser's session.
    expect((await fetch(`${origin}/api/logout`, { method: "POST", headers: { origin, cookie: safari } })).status).toBe(200);
    expect(await session(origin, safari)).toMatchObject({ paired: false });
    expect(await session(origin, chrome)).toMatchObject({ paired: true });
    expect((await host.devices.list()).map(device => device.id)).toEqual([local]);
    // The console can sign out every browser on this Mac; the entry stays.
    expect((await operator.action("local-sessions", "DELETE")).status).toBe(200);
    expect(await session(origin, chrome)).toMatchObject({ paired: false });
    expect((await host.devices.list()).map(device => device.id)).toEqual([local]);
    // Phones still pair as their own revocable devices.
    const phone = await host.devices.createPairingCode();
    const paired = await fetch(`${origin}/api/pair`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code: phone.code, name: "iPhone" }) });
    expect(paired.status).toBe(201);
    const phoneID = (await paired.json() as { device: { id: string } }).device.id;
    expect((await operator.action(`devices/${phoneID}`, "DELETE")).status).toBe(200);
  });
}, 30000);

test("LE-01b without the flag nothing changes: no fixed entry, and each local browser is its own revocable device", async () => {
  await fixture(false, async ({ host, origin, control }) => {
    expect(await host.devices.list()).toHaveLength(0);
    const operator = await consoleSession(control);
    expect((await enter(origin, await operator.grant())).status).toBe(201);
    const [device] = await host.devices.list();
    expect(device).toMatchObject({ kind: "browser" });
    expect((await operator.action(`devices/${device!.id}`, "DELETE")).status).toBe(200);
    expect((await fetch(`${origin}/api/local-entry`, { method: "POST", headers: { origin } })).status).toBe(404);
    expect((await session(origin)).localEntry).toBeFalsy();
  });
}, 30000);

test("LE-02 on the Host's own address the pairing page can ask the Host to open the workspace in the owner's session; the page never gets a grant", async () => {
  await fixture(true, async ({ origin, opened, control }) => {
    expect(await session(origin)).toMatchObject({ paired: false, localEntry: true });
    expect((await fetch(`${origin}/api/local-entry`, { method: "POST", headers: { origin: "https://foreign.example" } })).status).toBe(403);
    expect((await fetch(`${origin}/api/local-entry`, { method: "POST" })).status).toBe(403);
    const asked = await fetch(`${origin}/api/local-entry`, { method: "POST", headers: { origin } });
    expect(asked.status).toBe(202);
    expect(await asked.text()).not.toMatch(/[a-f0-9]{64}/);
    expect(opened).toHaveLength(1);
    const target = new URL(opened[0]!);
    expect(target.origin).toBe(origin);
    expect((await enter(origin, target.hash.slice("#/local-workspace/".length))).status).toBe(201);
    // Asking again straight away is refused rather than opening a burst of windows.
    expect((await fetch(`${origin}/api/local-entry`, { method: "POST", headers: { origin } })).status).toBe(429);
    await control.close();
    expect((await session(origin)).localEntry).toBeFalsy();
    expect((await fetch(`${origin}/api/local-entry`, { method: "POST", headers: { origin } })).status).toBe(404);
  });
}, 30000);

test("LE-03 serve --console --open opens the workspace on this Mac when the Host starts, signed in as the fixed entry", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-local-open-"));
  const log = join(data, "opened.txt"), opener = join(data, "open.sh");
  await writeFile(opener, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`); await chmod(opener, 0o700);
  const main = join(ROOT, "apps/linux/src/main.ts");
  const env = { ...process.env, OPENOX_MEDIA_URL: "http://127.0.0.1:9", OPENOX_LOCAL_HOST_ENTRY: "1", BROWSER: opener };
  const child = Bun.spawn([process.execPath, main, "serve", "--data", data, "--port", "0", "--name", "Open fixture", "--console", "--open"], { env, stdout: "pipe", stderr: "pipe" });
  try {
    for (let i = 0; i < 200 && !await stat(log).then(() => true, () => false); i++) await Bun.sleep(50);
    const target = new URL((await readFile(log, "utf8")).trim());
    expect(target.hostname).toBe("127.0.0.1");
    expect(target.hash.startsWith("#/local-workspace/")).toBe(true);
    const entered = await enter(target.origin, target.hash.slice("#/local-workspace/".length));
    expect(entered.status).toBe(201);
    expect((await entered.json() as { device: { kind: string } }).device.kind).toBe("local");
  } finally {
    child.kill("SIGTERM"); await child.exited; await rm(data, { recursive: true, force: true });
  }
}, 30000);

test("LE-04 the pairing page on this Mac offers Open on this Mac, and the opened link lands in the workspace without a code", async () => {
  await fixture(true, async ({ origin, opened }) => {
    const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../../apps/linux/node_modules/playwright-core");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" })).newPage();
      await page.goto(origin);
      await page.getByTestId("pair-local-open").click();
      await page.getByTestId("pair-local-status").waitFor();
      for (let i = 0; i < 50 && !opened.length; i++) await Bun.sleep(50);
      expect(opened).toHaveLength(1);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "le04-pair-page.png"), animations: "disabled" });
      // The owner's browser opens the link in a new tab; this tab notices the shared sign-in and continues by itself.
      const tab = await page.context().newPage();
      await tab.goto(opened[0]!);
      await tab.getByTestId("pair-code").waitFor({ state: "detached", timeout: 15000 });
      await page.getByTestId("pair-code").waitFor({ state: "detached", timeout: 15000 });
      expect(await page.evaluate(async () => (await (await fetch("/api/session")).json()).device.kind)).toBe("local");
    } finally { await browser.close(); }
  });
}, 60000);

test("LE-05 a browser signed in as this Mac can open the Host console from Settings; the Host opens it, and phones can't", async () => {
  await fixture(true, async ({ host, origin, control, opened }) => {
    const operator = await consoleSession(control);
    const local = (await enter(origin, await operator.grant())).headers.get("set-cookie")!.split(";")[0]!;
    expect(await (await fetch(`${origin}/api/session`, { headers: { cookie: local } })).json()).toMatchObject({ hostConsole: true });
    const phoneCode = await host.devices.createPairingCode();
    const phone = (await fetch(`${origin}/api/pair`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code: phoneCode.code, name: "iPhone" }) }))
      .headers.get("set-cookie")!.split(";")[0]!;
    expect((await (await fetch(`${origin}/api/session`, { headers: { cookie: phone } })).json() as { hostConsole?: boolean }).hostConsole).toBeFalsy();
    const ask = (cookie: string, requestOrigin?: string) => fetch(`${origin}/api/local-console`, { method: "POST", headers: { cookie, ...(requestOrigin ? { origin: requestOrigin } : {}) } });
    expect((await ask(phone, origin)).status).toBe(404);
    expect((await ask(local, "https://foreign.example")).status).toBe(403);
    expect((await ask(local)).status).toBe(403);
    const asked = await ask(local, origin);
    expect(asked.status).toBe(202);
    expect(await asked.text()).not.toContain("claim=");
    expect(opened.at(-1)!.startsWith(control.url)).toBe(true);
    expect((await ask(local, origin)).status).toBe(429);
    const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../../apps/linux/node_modules/playwright-core");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
      await context.addCookies([{ name: "ox_device", value: local.split("=")[1]!, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      await page.goto(`${origin}/#/settings/connections`);
      await page.getByTestId("connection-host-console").waitFor();
      await Bun.sleep(3100);
      const before = opened.length;
      await page.getByTestId("connection-host-console").click();
      for (let i = 0; i < 50 && opened.length === before; i++) await Bun.sleep(50);
      expect(opened.length).toBe(before + 1);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "le05-settings.png"), animations: "disabled" });
      const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      await phoneContext.addCookies([{ name: "ox_device", value: phone.split("=")[1]!, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const phonePage = await phoneContext.newPage();
      await phonePage.goto(`${origin}/#/settings/connections`);
      await phonePage.getByTestId("connection-host").waitFor();
      expect(await phonePage.getByTestId("connection-host-console").count()).toBe(0);
    } finally { await browser.close(); }
  });
}, 60000);

// OPENOX_NATIVE_APPS works only with the personal-agent workspace, as on the owner's Host; Tailscale is never read.
const withNativeApps = async (on: boolean, work: () => Promise<void>) => {
  const keys = ["OPENOX_NATIVE_APPS", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_TAILSCALE_CLI"] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { OPENOX_NATIVE_APPS: on ? "1" : "0", OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_TAILSCALE_CLI: "" });
  try { await work(); }
  finally { for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } }
};
const pairWith = (origin: string, code: string, name: string) => fetch(`${origin}/api/pair`, { method: "POST", headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ code, name }) });

test("PD-03 with OPENOX_NATIVE_APPS the Host console's pairing sheet names the device that used its code, with Pair another device and Done; without the flag it reads used or replaced, as before", async () => {
  for (const flag of [true, false]) await withNativeApps(flag, () => fixture(true, async ({ origin, control }) => {
    const operator = await consoleSession(control);
    const created = await (await operator.action("pairing", "POST")).json() as { state: string; url: string };
    expect(created.state).toBe("active");
    expect((await pairWith(origin, new URL(created.url).hash.slice("#/pair/".length), "QA tablet")).status).toBe(201);
    const { pairing } = await (await fetch(`${control.url}api/state`, { headers: { cookie: operator.cookie } })).json() as { pairing: Record<string, unknown> };
    expect(pairing).toMatchObject(flag ? { state: "used", device: { name: "QA tablet", kind: "browser" } } : { state: "used-or-replaced" });
    if (!flag) expect(pairing.device).toBeUndefined();
    const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../../apps/linux/node_modules/playwright-core");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" })).newPage();
      await page.goto(control.link("pair").url);
      const sheet = page.getByTestId("console-pair-dialog");
      await sheet.waitFor();
      if (flag) {
        await sheet.getByTestId("console-pairing-used").waitFor();
        expect(await sheet.getByTestId("console-pairing-used").innerText()).toContain("QA tablet is connected");
        expect(await sheet.getByTestId("console-pair-regenerate").innerText()).toBe("Pair another device");
        await sheet.getByTestId("console-pair-done").waitFor();
        expect(await sheet.getByTestId("console-pairing-code").count()).toBe(0);
        if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "pd03-console-used.png"), animations: "disabled" });
        // A new code; this fixture's address is only reachable on this computer, so it shows the code without a QR.
        await sheet.getByTestId("console-pair-regenerate").click();
        await sheet.getByTestId("console-pairing-code").waitFor();
        expect(await sheet.getByTestId("console-pairing-used").count()).toBe(0);
        expect(await sheet.getByTestId("console-pair-done").count()).toBe(0);
        await sheet.getByTestId("console-pair-close").click();
        await sheet.waitFor({ state: "hidden" });
      } else {
        await sheet.getByTestId("console-pairing-status").getByText("This invitation was used or replaced").waitFor();
        expect(await sheet.getByTestId("console-pairing-used").count()).toBe(0);
        expect(await sheet.getByTestId("console-pair-done").count()).toBe(0);
      }
    } finally { await browser.close(); }
  }));
}, 120_000);

test("PD-04 without OPENOX_NATIVE_APPS, Pair a device in Settings keeps showing its code after a device uses it, as before", async () => {
  await withNativeApps(false, () => fixture(true, async ({ host, origin }) => {
    const invitation = await host.devices.createPairingCode();
    const operator = (await pairWith(origin, invitation.code, "Operator")).headers.get("set-cookie")!.split(";")[0]!;
    const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../../apps/linux/node_modules/playwright-core");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
      await context.addCookies([{ name: "ox_device", value: operator.split("=")[1]!, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      await page.goto(`${origin}/#/settings/connections`);
      await page.getByTestId("connection-pair").click();
      const dialog = page.getByTestId("pairing-dialog");
      const code = await dialog.getByTestId("pairing-code").innerText();
      expect((await pairWith(origin, code, "QA tablet")).status).toBe(201);
      await Bun.sleep(3_000);
      expect(await dialog.getByTestId("pairing-code").innerText()).toBe(code);
      expect(await dialog.getByTestId("pairing-state").count()).toBe(0);
      expect(await dialog.getByTestId("pairing-used").count()).toBe(0);
    } finally { await browser.close(); }
  }));
}, 60_000);

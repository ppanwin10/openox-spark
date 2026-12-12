import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, shot } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { relayCertificate, tunnelPort } from "./fixtures/relay-tunnel";
import { startRelayChannel } from "../../../../../apps/linux/src/remote-access/relay-channel";

// Decision 0084 (RA-68 in a real browser, Host side only): the workspace opened at the relay's own name by Chromium, through a fixture tunnel, trusting this test's certificate by its key alone.
// It pairs with the typed code, chats with a fake provider as the scripted model, and records every call the page makes that the relay refuses, so that what the web client asks for at home
// but may not ask for away is known and the page's copy for it can be written (design §5.7).
const hostname = "k7q3x9m2c4v8b5n1z6ra.relay.test";
const deepseekChat = "https://api.deepseek.com/chat/completions";
const reply = "Hello from your Host, through the relay.";
const alone = { browser: false, name: "relay-page" };
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(import.meta.dir, "../../../../../apps/linux/web/onboarding.ts"), "utf8"))![1]!;

test("RA-68 a browser at the relay's name pairs with the typed code and chats, and the calls the relay refuses along the way are the known ones", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ox-relay-page-"));
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  try {
    await fixture(async f => {
      f.on(deepseekChat, () => completions(reply));
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      const { cert, key, spki } = await relayCertificate(directory, hostname);
      const channel = await startRelayChannel(f.host, { directory: join(directory, "remote-access"), hostname, tls: { cert, key }, pairingIntervalMs: 0 });
      f.host.relayChannel = { hostname };
      const tunnel = await tunnelPort(channel.socket, "203.0.113.5");
      const browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=MAP ${hostname} 127.0.0.1:${tunnel.port}`, `--ignore-certificate-errors-spki-list=${spki}`] });
      try {
        const refused: string[] = [], failed: string[] = [];
        const visit = async (width: number, language: "en" | "zh", dark: boolean) => {
          const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", locale: language === "zh" ? "zh-CN" : "en-US", colorScheme: dark ? "dark" : "light" });
          // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
          await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
          const page = await context.newPage();
          page.on("response", response => {
            const url = new URL(response.url());
            if (url.hostname !== hostname || !url.pathname.startsWith("/api/") || response.status() < 400) return;
            const call = `${response.request().method()} ${url.pathname} ${response.status()}`;
            void response.text().then(text => (text.includes("not_available_remotely") ? refused : failed).push(call), () => failed.push(call));
          });
          await page.goto(`https://${hostname}/`);
          return page;
        };

        const page = await visit(1280, "en", false);
        await page.getByTestId("pair-code").waitFor();
        await shot(page, "relay-pair-en-1280");
        // The wrong code is refused with the Host's words; the right one pairs, and the page that opens is the workspace.
        const made = await f.json<any>("/api/devices/pairing", "POST");
        await page.getByTestId("pair-code").fill("WRNG-CODE");
        await page.getByTestId("pair-submit").click();
        await page.getByTestId("pair-error").filter({ hasText: "not correct" }).waitFor();
        await page.getByTestId("pair-code").fill(made.code);
        await page.getByTestId("pair-submit").click();
        await page.getByTestId("composer-input").waitFor();
        // Decision 0107 (2b-2b): the start before pairing forgot this browser's answer with the copy, so with the owner's gates it's asked once now.
        if (process.env.OPENOX_FULL_COPY === "1" && process.env.OPENOX_OFFLINE_COPY === "1") {
          await page.getByTestId("full-copy-question").waitFor({ timeout: 10_000 });
          await page.getByTestId("dialog-action-no").click();
        }
        await page.getByTestId("composer-input").fill("Hello through the relay");
        await page.getByTestId("send").click();
        await page.getByTestId("agent-message").filter({ hasText: reply }).waitFor();
        await shot(page, "relay-chat-en-1280");
        expect(await page.evaluate(() => document.cookie)).toBe("");
        const cookies = await page.context().cookies();
        expect(cookies.map(cookie => [cookie.name, cookie.secure, cookie.httpOnly, cookie.sameSite])).toEqual([["__Host-ox_device", true, true, "Strict"]]);
        // Settings and the other pages a person opens first, to see what the relay refuses a page that asks for it.
        for (const hash of ["#/settings/general", "#/settings/models", "#/settings/computer", "#/settings/devices", "#/feed", "#/goals"]) {
          await page.goto(`https://${hostname}/${hash}`);
          await Bun.sleep(1_200);
        }
        await shot(page, "relay-settings-en-1280");
        // The only call the Host itself refused is the wrong code; what the relay refuses is the Connectors and Repositories lists, which a page opened from Settings asks for.
        expect(failed).toEqual(["POST /api/pair 403"]);
        expect([...new Set(refused)].sort()).toEqual(["GET /api/repositories 403", "GET /api/services 403"]);
        await page.context().close();

        // The same on a phone-sized page in Chinese, dark: the pairing screen reads natively and nothing is wider than the screen.
        const phone = await visit(390, "zh", true);
        await phone.getByTestId("pair-code").waitFor();
        expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await shot(phone, "relay-pair-zh-390");
        await phone.context().close();
      } finally { await browser.close(); await tunnel.stop(); await channel.stop(); }
    }, { OPENOX_REMOTE_ACCESS: "1", OPENOX_REMOTE_ACCESS_PAIRING: "1" }, alone);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 180_000);

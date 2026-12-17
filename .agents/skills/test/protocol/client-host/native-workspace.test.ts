import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { newChat, useModel, view } from "./fixtures/held-model";
import { fixture } from "./fixtures/model-browser";

const settings = { OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1",
  OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_VOICE_INPUT: "1", OPENOX_LOCAL_SPEECH: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };

test.if(process.platform === "darwin")("NWP-01–05: a paired Swift client and a browser share chats, receipts, sections and the same account", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-workspace-"));
  try {
    const executable = join(work, "client");
    const sources = ["HostRecord", "HostConnection", "ComputerAPI", "WorkspaceClient", "WorkspaceCollections"].map(name => join(ROOT, `apps/native/Shared/${name}.swift`));
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor",
      "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`, "-module-cache-path", join(work, "modules"),
      ...sources, join(import.meta.dir, "fixtures/workspace-client.swift"), "-o", executable], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    await fixture(async f => {
      const model = await useModel(f), side = await newChat(f);
      await f.json(`/api/conversations/${side}/messages`, "POST", { text: "Existing side chat" });
      const original = await f.until(() => view(f, side), item => !item.busy);
      expect(original.busy).toBe(false);
      await f.json("/api/goals", "POST", { title: "Museum visit", outcome: "Plan the afternoon" }, { "idempotency-key": crypto.randomUUID() });
      await f.json("/api/skills", "POST", { name: "review-notes", description: "Use when reviewing notes.", instructions: "Check the supplied notes against the original text." });
      const client = Bun.spawn([executable], { stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.phone, side,
        connection: f.host.settings.profile.id })]), stdout: "pipe", stderr: "inherit", timeout: 30_000 });
      const result = await new Response(client.stdout).text();
      expect(await client.exited).toBe(0);
      const main = Number(result.trim());
      expect((await f.json("/api/conversations/main")).id).toBe(main);
      expect((await view(f, side)).blocks).toEqual(original.blocks);
      const chat = await f.until(() => view(f, main), item => !item.busy);
      expect(chat.busy).toBe(false);
      expect(model.requests).toHaveLength(2);
      expect(chat.summary.unread).toBe(false);
      expect((await f.json("/api/settings")).quietDiscovery).toBe(false);
      expect((await f.json<{ skills: { name: string; enabled: boolean }[] }>("/api/skills")).skills.find(row => row.name === "review-notes")?.enabled).toBe(false);
      expect((await f.json("/api/settings")).appNavigation).toEqual({ tabs: ["feed", "connectors", "ideas", "goals"], others: ["library"] });
      const page = await f.open(f.mac, 390, { touch: true });
      await page.getByText("Answer 2", { exact: true }).first().waitFor();
      expect(await page.getByTestId("user-message").allTextContents()).toHaveLength(1);
      expect(await page.getByTestId("user-message").innerText()).toContain("Morning note");
      expect(await page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(items => items.map(i => i.getAttribute("aria-label"))))
        .toEqual(["Main chat", "Feed", "Connectors", "Ideas", "Goals"]);
    }, settings, { name: "native-workspace" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

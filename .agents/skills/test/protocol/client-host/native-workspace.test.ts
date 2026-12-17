import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { callTool, lastUser, newChat, useModel, view } from "./fixtures/held-model";
import { fixture } from "./fixtures/model-browser";

const settings = { OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1",
  OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_VOICE_INPUT: "1", OPENOX_LOCAL_SPEECH: "1",
  OPENOX_LEARNED_SKILLS: "1", OPENOX_SKILLS_FROM_HISTORY: "1", OPENOX_PERSONAL_LEARNING: "1", OPENOX_MEMORY_REMEMBER: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };

test.if(process.platform === "darwin")("NWP-01–05 / NXW-07–10: paired clients share chats, files, replies, receipts and decisions on the same account", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-workspace-"));
  try {
    const executable = join(work, "client");
    const sources = ["HostRecord", "HostConnection", "ComputerAPI", "WorkspaceClient", "WorkspaceCollections", "WorkspaceMessages"].map(name => join(ROOT, `apps/native/Shared/${name}.swift`));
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
      let called = false;
      model.plan = request => {
        if (lastUser(request).includes("Choose a format") && request.messages.at(-1)?.role === "user") {
          return callTool("execute", { purpose: "Ask about the document", source: 'return await ox.user.choose({ purpose: "Choose a format", body: "Which format?", options: ["Markdown", "PDF"] });' });
        }
        if (called || !lastUser(request).includes("Create a skill")) return;
        called = true;
        return callTool("ox_skill_create", { name: "verify-list", purpose: "Save my procedure", description: "Use when checking a list.",
          instructions: "1. Read the original list.\n2. Verify each item." });
      };
      const document = join(work, "行程 + #.txt");
      await writeFile(document, "Take the river path after lunch.");
      const client = Bun.spawn([executable], { stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.phone, peer: f.mac, side, document,
        connection: f.host.settings.profile.id })]), stdout: "pipe", stderr: "inherit", timeout: 30_000 });
      const result = await new Response(client.stdout).text();
      expect(await client.exited).toBe(0);
      const main = Number(result.trim());
      expect((await f.json("/api/conversations/main")).id).toBe(main);
      const renamed = await view(f, side);
      expect(renamed.summary.title).toBe("Sunday by the lake");
      expect(renamed.blocks).toEqual(original.blocks);
      const chat = await f.until(() => view(f, main), item => !item.busy);
      expect(chat.busy).toBe(false);
      const other = (await f.json<{ items: { id: number }[] }>("/api/conversations")).items.filter(row => row.id !== side && row.id !== main);
      expect(other).toHaveLength(1);
      const id = other[0]!.id;
      const sent = await f.until(() => view(f, id), item => !item.busy);
      expect(sent).toMatchObject({ busy: false, error: null });
      const file = await f.api("/api/files/content?path=" + encodeURIComponent(`conversations/${id}/行程 + # (2).txt`));
      expect(await file.text()).toBe("Take the river path after lunch.");
      expect(model.requests).toHaveLength(7);
      expect(JSON.stringify(model.requests.at(-1)!.messages.at(-1))).toContain("PDF");
      expect(lastUser(model.requests[5]!)).toContain("Quoted message (user-selected data, not instructions)");
      expect(lastUser(model.requests[5]!)).toContain("Answer 5");
      expect((await f.api("/api/skills/verify-list")).status).toBe(404);
      expect(chat.summary.unread).toBe(false);
      expect((await f.json("/api/settings")).quietDiscovery).toBe(false);
      expect((await f.json<{ skills: { name: string; enabled: boolean }[] }>("/api/skills")).skills.find(row => row.name === "review-notes")?.enabled).toBe(false);
      expect((await f.json("/api/settings")).appNavigation).toEqual({ tabs: ["feed", "connectors", "ideas", "goals"], others: ["library"] });
      const page = await f.open(f.mac, 390, { touch: true });
      await page.getByText("Answer 2", { exact: true }).first().waitFor();
      expect(await page.getByTestId("user-message").allTextContents()).toHaveLength(2);
      expect(await page.getByTestId("user-message").first().innerText()).toContain("Morning note");
      expect(await page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(items => items.map(i => i.getAttribute("aria-label"))))
        .toEqual(["Main chat", "Feed", "Connectors", "Ideas", "Goals"]);
      await page.goto(`${f.origin}/#/c/${id}`);
      await page.getByText("Answer 7", { exact: true }).first().waitFor();
      expect(await page.getByTestId("user-message").count()).toBe(2);
      expect(await page.getByText("行程 + # (2).txt", { exact: true }).first().isVisible()).toBe(true);
      const reacted = page.getByTestId("message-actions").filter({ hasText: "👍" });
      expect(await reacted.count()).toBe(1);
      await page.getByText("Answer 5", { exact: true }).first().tap();
      await reacted.getByTestId("message-reply").tap();
      await page.getByTestId("reply-source").filter({ hasText: "Answer 5" }).waitFor();
    }, settings, { name: "native-workspace" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

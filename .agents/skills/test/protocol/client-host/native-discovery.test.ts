import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { bulletin, discoveryConversation, discoverySettings, proposal } from "./fixtures/discovery-records";
import { fixture, shot } from "./fixtures/model-browser";
import { workspaceCaller } from "./fixtures/workspace-caller";

test("NXW-81/84: browser discussions use the actual chat results and stay unsent", () => fixture(async f => {
  const { model, post, other } = await discoveryConversation(f);
  const requests = model.requests.length;
  for (const [cookie, width] of [[f.mac, 1200], [f.phone, 390]] as const) {
    const page = await f.open(cookie, width, { hash: "#/feed", touch: width < 600 });
    try {
      await page.getByTestId(`feed-act-${post}`).waitFor();
      await shot(page, `feed-${width}`);
      await page.getByTestId(`feed-act-${post}`).click();
      const composer = page.getByTestId("composer-input");
      await composer.waitFor();
      expect(await composer.inputValue()).toContain(bulletin.sources[0]!.url);
      await page.goto(`${f.origin}/#/ideas`);
      const idea = page.getByTestId(`idea-row-${other}`);
      await idea.waitFor();
      await page.waitForFunction(() => !document.getAnimations().some(animation =>
        animation.playState === "running" && animation.effect?.getTiming().iterations === 1));
      await shot(page, `ideas-${width}`);
      await idea.getByRole("button").first().click();
      await page.waitForFunction(value => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === value, proposal.action);
      expect(await composer.inputValue()).toBe(proposal.action);
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(requests);
  expect((await f.json("/api/conversations")).items).toHaveLength(1);
  expect((await f.json("/api/goals")).goals).toHaveLength(0);
  expect(f.opened).toEqual([]);
}, discoverySettings, { name: "discovery-browser" }), 60_000);

test.if(process.platform === "darwin")("NXW-81–85: native feedback, original chat and discussion use only the reviewed record", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-discovery-"));
  try {
    const app = await workspaceCaller(work, "workspace-discovery");
    await fixture(async f => {
      const { chat, model, post, idea, other, list } = await discoveryConversation(f);
      const requests = model.requests.length;
      const run = async (action: string) => {
        const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id,
          chat, post, idea, other, action, words: proposal.action, citation: bulletin.sources[0]!.url, why: bulletin.why };
        const process = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 20_000 });
        const output = await new Response(process.stdout).text();
        expect(await process.exited).toBe(0);
        expect(output.trim()).toBe(action);
      };
      const patch: string[] = [];
      let interrupt = false;
      const original = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(request: Request, mutation: boolean, perform: () => Promise<T>) => {
        const path = new URL(request.url).pathname;
        if (request.method !== "PATCH" || !/\/(feed|ideas)\/items\//.test(path)) return original(request, mutation, perform);
        patch.push(path);
        const result = await original(request, mutation, perform);
        if (interrupt) throw new HTTPError(503, "Interrupted after storing the preference");
        return result;
      };
      await run("review");
      expect(patch).toEqual([]);
      interrupt = true;
      await run("lost");
      interrupt = false;
      expect(patch).toEqual([`/api/feed/items/${post}`]);
      expect((await list("feed"))[0]).toMatchObject({ id: post, loved: true, revision: 2 });
      await run("hide");
      expect(await list("ideas")).toHaveLength(1);
      expect((await list("ideas", true)).find(row => row.id === idea)).toMatchObject({ revision: 2, hidden: true });
      await run("restore");
      expect((await list("ideas")).find(row => row.id === idea)).toMatchObject({ revision: 3, hidden: false });
      expect(patch).toEqual([`/api/feed/items/${post}`, `/api/ideas/items/${idea}`, `/api/ideas/items/${idea}`]);
      await f.json("/api/settings/quiet-discovery", "PUT", { enabled: false });
      await run("paused");
      expect(await list("ideas", true)).toHaveLength(1);
      await f.json("/api/settings/quiet-discovery", "PUT", { enabled: true });
      await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.idea.publish", policy: "block" });
      await run("denied");
      const peer = (await f.host.devices.list()).find(device => device.name === "QA phone");
      expect(peer).toBeDefined();
      expect((await f.api(`/api/devices/${peer!.id}`, "DELETE")).ok).toBeTrue();
      await run("unpaired");
      expect(patch).toHaveLength(3);
      expect(model.requests).toHaveLength(requests);
      expect((await f.json("/api/conversations")).items).toHaveLength(1);
      expect((await f.json("/api/goals")).goals).toHaveLength(0);
      expect(f.opened).toEqual([]);
    }, discoverySettings, { name: "native-discovery", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 90_000);

test.if(process.platform === "darwin")("NXW-87–89: Feed instructions survive a lost result and a peer edit without generating", async () => {
  const work = await mkdtemp(join(tmpdir(), "feed-instructions-"));
  try {
    await fixture(async f => {
      const { chat, model, post, idea, other, list } = await discoveryConversation(f);
      const requests = model.requests.length, feed = await list("feed"), ideas = await list("ideas");
      const text = "Evening openings only.\n保留原始链接。", proposed = "After work: café.\nKeep it brief.";
      const page = await f.open(f.mac, 1200, { hash: "#/feed" });
      await page.getByTestId("feed-prompt-edit").click();
      await page.getByTestId("feed-prompt-input").fill(text);
      await shot(page, "feed-instructions");
      await page.getByTestId("feed-prompt-save").click();
      await page.getByTestId("feed-prompt-editor").waitFor({ state: "detached" });
      const read = async () => (await f.json<{ prompt: { text: string; revision: number } }>("/api/feed")).prompt;
      const initial = await read();
      expect(initial).toEqual({ text, revision: 2 });
      await page.context().close();
      const phone = await f.open(f.phone, 390, { hash: "#/feed", touch: true, language: "zh", dark: true });
      try {
        await phone.getByTestId("feed-prompt-edit").click();
        expect(await phone.getByRole("textbox", { name: "动态提示词", exact: true }).inputValue()).toBe(text);
        await shot(phone, "feed-instructions-zh");
        const field = phone.getByTestId("feed-prompt-input");
        await field.fill(proposed);
        await phone.context().setOffline(true);
        await phone.getByTestId("feed-prompt-save").click();
        await phone.getByTestId("feed-prompt-error").waitFor();
        expect(await field.inputValue()).toBe(proposed);
        await shot(phone, "feed-instructions-offline");
        await phone.context().setOffline(false);
        expect(await read()).toEqual(initial);
        await field.fill(text);
        await phone.getByTestId("feed-prompt-cancel").click();
        await phone.getByTestId("feed-prompt-editor").waitFor({ state: "detached" });
        expect(await read()).toEqual(initial);
      } finally { await phone.context().close(); }
      const app = await workspaceCaller(work, "workspace-discovery");
      const route = f.host.route.bind(f.host), original = route("feed");
      if (!original) throw Error("Missing Feed owner");
      let writes = 0, interruptions = 0;
      const wrapped: typeof original = async (request, url, parts, owner) => {
        const lost = () => Response.json({ error: "Interrupted" }, { status: 503 });
        if (request.method === "PATCH" && parts[0] === "prompt") {
          writes++;
          if (writes === 1) return lost();
          const result = await original(request, url, parts, owner);
          if (writes === 2) { interruptions = 1; return lost(); }
          if (writes === 3 && result.ok) {
            const saved = await read();
            expect(saved).toEqual({ revision: 4, text: proposed.normalize("NFD") });
            return Response.json({ ...saved, text: proposed });
          }
          return result;
        }
        if (request.method === "GET" && interruptions === 1) { interruptions++; return lost(); }
        return original(request, url, parts, owner);
      };
      f.host.route = key => key === "feed" ? wrapped : route(key);
      const input = { origin: f.origin, cookie: f.phone, peer: f.mac, connection: f.host.settings.profile.id, chat,
        post, idea, other, action: "prompt", words: proposal.action, citation: bulletin.sources[0]!.url, why: bulletin.why, text, proposed };
      const child = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 30_000 });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output.trim()).toBe("prompt");
      expect([writes, interruptions]).toEqual([6, 2]);
      expect(await read()).toEqual({ text: proposed, revision: 6 });
      await f.restart();
      expect(await read()).toEqual({ text: proposed, revision: 6 });
      expect(await list("feed")).toEqual(feed);
      expect(await list("ideas")).toEqual(ideas);
      expect((await f.json("/api/feed")).generation).toBeNull();
      expect((await f.json("/api/conversations")).items).toHaveLength(1);
      expect(model.requests).toHaveLength(requests);
      expect(f.opened).toEqual([]);
    }, discoverySettings, { name: "feed-instructions" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 90_000);

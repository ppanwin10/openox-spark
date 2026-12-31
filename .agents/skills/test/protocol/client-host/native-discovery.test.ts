import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { bulletin, discoveryConversation, discoverySettings, proposal } from "./fixtures/discovery-records";
import { view } from "./fixtures/held-model";
import { fixture, focused, shot } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

test("NWO-11 the desktop rail cannot clip a Feed post's icon at the layout breakpoint", () => fixture(async f => {
  const { post } = await discoveryConversation(f);
  const page = await f.open(f.mac, 900, { hash: "#/feed" });
  const mark = page.getByTestId(`feed-post-${post}`).locator(".feed-post-icon");
  await mark.waitFor();
  for (const width of [900, 899, 1200]) {
    await page.setViewportSize({ width, height: 700 });
    const visible = await mark.evaluate(icon => {
      const page = icon.closest(".muse-discovery-page")!.getBoundingClientRect(), box = icon.getBoundingClientRect();
      return box.width > 0 && box.left >= page.left && box.right <= page.right;
    });
    expect({ width, visible }).toEqual({ width, visible: true });
  }
}, { ...discoverySettings, OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1" }), 45_000);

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

for (const touch of [false, true]) {
  test(`NXW-92/93: more Ideas never borrow an unrelated Main ${touch ? "attachment" : "quote"}`, () => fixture(async f => {
    const { model, other, list } = await discoveryConversation(f);
    const main = (await f.json("/api/conversations/main", "POST", {})).id;
    model.plan = () => completions("Keep the ticket handy.");
    await f.json(`/api/conversations/${main}/messages`, "POST", { text: "What should I bring?" });
    expect((await f.until(() => view(f, main), item => !item.busy)).busy).toBeFalse();
    const count = model.requests.length, ideas = await list("ideas");
    const page = await f.open(touch ? f.phone : f.mac, touch ? 390 : 1200, { hash: "#/main", touch, dark: touch, language: touch ? "zh" : "en" });
    try {
      const field = page.getByTestId("composer-input"), held = page.getByTestId(touch ? "attachment-chip" : "reply-draft");
      await page.getByText("Keep the ticket handy.", { exact: true }).first().waitFor();
      if (touch) {
        await page.getByTestId("attach-input").setInputFiles({ name: "gallery.txt", mimeType: "text/plain", buffer: Buffer.from("Private list") });
      } else {
        const part = page.locator(".message-part").first();
        await part.hover();
        await part.getByTestId("message-reply").click();
      }
      await held.waitFor();
      expect(await field.inputValue()).toBe("");
      const more = async () => {
        await page.goto(`${f.origin}/#/ideas`);
        await page.getByTestId(`discovery-item-menu-${other}`).click();
        await page.getByTestId("idea-more").click();
        await field.waitFor();
      };
      await more();
      await held.waitFor();
      await page.waitForFunction(() => !document.getAnimations().some(animation =>
        animation.playState === "running" && animation.effect?.getTiming().iterations === 1));
      await shot(page, touch ? "idea-file" : "idea-quote");
      expect(await field.inputValue()).toBe("");
      const notice = page.getByTestId("toast-info");
      expect(await notice.innerText()).not.toMatch(/scheduled|安排的任务/);
      const message = await notice.boundingBox(), composer = await page.getByTestId("composer").boundingBox();
      expect(message!.y + message!.height).toBeLessThanOrEqual(composer!.y - 4);
      expect(await notice.evaluate(element => {
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.fillStyle = getComputedStyle(element).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3];
      })).toBe(255);
      if (!touch) {
        await page.getByTestId("reply-cancel").click();
        await more();
        expect(await field.inputValue()).toBe(`Give me more ideas like this one: ${proposal.name}`);
        await field.fill("My own question");
        await more();
        expect(await field.inputValue()).toBe("My own question");
      }
      expect(await list("ideas")).toEqual(ideas);
      expect((await f.json("/api/conversations")).items).toHaveLength(2);
      expect((await f.json("/api/goals")).goals).toHaveLength(0);
      expect(model.requests).toHaveLength(count);
    } finally { await page.context().close(); }
  }, { ...discoverySettings, OPENOX_DEVICE_CONTINUITY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1" },
  { name: "more-ideas" }), 60_000);
}

test("NXW-93b: the complete Feed picker fits, cancels and changes only its own post", () => fixture(async f => {
  const { model, post, list } = await discoveryConversation(f);
  const count = model.requests.length;
  for (const width of [320, 1200]) {
    const touch = width === 320;
    const page = await f.open(touch ? f.phone : f.mac, width, { hash: "#/feed", touch, dark: !touch });
    try {
      const entry = page.getByTestId(`feed-post-${post}`), picker = page.locator(".feed-reactions");
      const react = entry.getByRole("button", { name: "React", exact: true });
      const heading = await entry.locator("h2").boundingBox(), more = await page.getByTestId(`discovery-item-menu-${post}`).boundingBox();
      expect(more!.y).toBeLessThan(heading!.y + heading!.height);
      expect(more!.x).toBeGreaterThanOrEqual(heading!.x + heading!.width);
      if (touch) await entry.locator("h2").tap(); else await entry.hover();
      await react.click();
      await picker.waitFor();
      const choices = picker.locator("button");
      expect(await choices.allInnerTexts()).toEqual(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
      await picker.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
      const bounds = await choices.evaluateAll(items => items.map(item => {
        const box = item.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
          box.height >= 44 && box.width >= 44 && item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }));
      expect(bounds).toEqual(Array(6).fill(true));
      await shot(page, `reactions-${width}`);
      const current = (await list("feed"))[0]!.revision;
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached", timeout: 2_000 });
      expect((await list("feed"))[0]!.revision).toBe(current);
      await react.click();
      await (touch ? choices.first() : choices.last()).click();
      const saved = entry.locator(".feed-post-reaction");
      await saved.waitFor();
      expect(await saved.innerText()).toBe(touch ? "👍" : "🙏");
      expect((await list("feed"))[0]).toMatchObject({ revision: current + 1, loved: false });
      await saved.click();
      await saved.waitFor({ state: "detached" });
      expect((await list("feed"))[0]).not.toHaveProperty("reaction");
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(count);
}, discoverySettings, { name: "feed-picker" }), 60_000);

test("NXW-93b: dismissed posts and Ideas cannot start a draft or accept a reaction", () => fixture(async f => {
  const { model, post, other, list } = await discoveryConversation(f);
  const count = model.requests.length;
  for (const [pageName, id] of [["feed", post], ["ideas", other]] as const) {
    await f.json(`/api/${pageName}/items/${id}`, "PATCH", { expectedRevision: 1, hidden: true });
    const page = await f.open(f.phone, 390, { hash: `#/${pageName}`, touch: true });
    try {
      await page.getByTestId("discovery-menu").click();
      await page.getByTestId("discovery-show-hidden").click();
      const row = page.getByTestId(pageName === "feed" ? `feed-post-${id}` : `idea-row-${id}`);
      await row.waitFor();
      if (pageName === "feed") {
        await row.locator("h2").tap();
        expect(await row.getByRole("button", { name: "React", exact: true }).isVisible()).toBeFalse();
        expect(await page.getByTestId(`feed-act-${id}`).isVisible()).toBeFalse();
      } else expect(await row.locator(".idea-row-open").isEnabled()).toBeFalse();
      await page.getByTestId(`discovery-item-menu-${id}`).click();
      await page.getByTestId("discovery-restore").waitFor();
      expect(await page.getByTestId("idea-more").count()).toBe(0);
      await shot(page, `restore-${pageName}`);
      await page.getByTestId("discovery-restore").click();
      expect(await f.until(() => list(pageName), items => items.some(item => item.id === id)))
        .toContainEqual(expect.objectContaining({ id, hidden: false, revision: 3 }));
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(count);
  expect((await f.json("/api/conversations")).items).toHaveLength(1);
}, discoverySettings, { name: "restore-only" }), 60_000);

test("NXW-93c: a withdrawn chat Idea takes its open menu with it", () => fixture(async f => {
  const { idea, other, model } = await discoveryConversation(f);
  const count = model.requests.length;
  const page = await f.open(f.phone, 390, { hash: "#/ideas", touch: true });
  try {
    const row = page.getByTestId(`idea-row-${idea}`);
    await page.getByTestId(`discovery-item-menu-${idea}`).tap();
    await page.getByTestId("idea-more").waitFor();
    await f.json("/api/settings/quiet-discovery", "PUT", { enabled: false });
    await row.waitFor({ state: "detached" });
    await page.getByTestId(`idea-row-${other}`).waitFor();
    await shot(page, "idea-withdrawn");
    expect(await page.getByTestId("idea-more").count()).toBe(0);
    expect(await page.getByTestId("idea-do").count()).toBe(0);
    await page.goto(`${f.origin}/#/main`);
    expect(await page.getByTestId("composer-input").inputValue()).toBe("");
    expect(model.requests).toHaveLength(count);
  } finally { await page.context().close(); }
}, discoverySettings, { name: "idea-withdrawn" }), 60_000);

test("NXW-93c: neither draft action accepts a changed, unreadable or late Idea", () => fixture(async f => {
  const { other, model } = await discoveryConversation(f);
  const count = model.requests.length;
  const page = await f.open(f.mac, 1200, { hash: "#/ideas" });
  const release = Promise.withResolvers<void>();
  try {
    const menu = page.getByTestId(`discovery-item-menu-${other}`), error = page.getByTestId("discovery-read-error");
    const editor = page.getByTestId("composer-input");
    for (const action of ["idea-more", "idea-do"]) {
      await menu.click();
      await page.route("**/api/ideas?*", async route => {
        if (action === "idea-do") return route.fulfill({ status: 503, json: { error: "Read interrupted" } });
        const response = await route.fetch(), data = await response.json();
        const item = data.items.find((row: { id: string }) => row.id === other);
        item.revision++;
        await route.fulfill({ response, json: data });
      }, { times: 1 });
      await page.getByTestId(action).click();
      await error.or(editor).first().waitFor();
      expect(await editor.count()).toBe(0);
      expect(new URL(page.url()).hash).toBe("#/ideas");
      await page.getByTestId("discovery-retry").click();
      await error.waitFor({ state: "hidden" });
    }
    await menu.click();
    const started = Promise.withResolvers<void>();
    await page.route("**/api/ideas?*", async route => {
      started.resolve();
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await page.getByTestId("idea-more").click();
    await started.promise;
    await page.goto(`${f.origin}/#/feed`);
    await page.getByTestId("feed-prompt").waitFor();
    const done = page.waitForResponse(response => new URL(response.url()).pathname === "/api/ideas");
    release.resolve();
    await (await done).finished();
    await page.goto(`${f.origin}/#/main`);
    expect(await editor.inputValue()).toBe("");
    expect((await f.json("/api/conversations")).items).toHaveLength(1);
    expect(model.requests).toHaveLength(count);
  } finally { release.resolve(); await page.context().close(); }
}, discoverySettings, { name: "idea-current" }), 60_000);

test.if(process.platform === "darwin")("NXW-81–85 / NXW-90–91: native feedback, original chat and discussion use only the reviewed record", async () => {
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
      const patch: string[] = [], edits: unknown[] = [];
      let interrupt = false;
      const original = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(request: Request, mutation: boolean, perform: () => Promise<T>) => {
        const path = new URL(request.url).pathname;
        if (request.method !== "PATCH" || !/\/(feed|ideas)\/items\//.test(path)) return original(request, mutation, perform);
        patch.push(path);
        edits.push(await request.clone().json());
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
      await run("react");
      expect((await list("feed"))[0]).toMatchObject({ id: post, loved: true, revision: 4, reaction: "😢" });
      interrupt = true;
      await run("remove");
      interrupt = false;
      expect(edits.slice(3)).toEqual([{ expectedRevision: 2, reaction: "👍" }, { expectedRevision: 3, reaction: "😢" },
        { expectedRevision: 4, reaction: null }]);
      expect((await list("feed"))[0]).not.toHaveProperty("reaction");
      expect((await list("feed"))[0]).toMatchObject({ id: post, revision: 5, loved: true, sources: bulletin.sources });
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
      expect(patch).toHaveLength(6);
      await f.restart();
      expect((await list("feed"))[0]).toMatchObject({ id: post, revision: 5, loved: true });
      expect((await list("feed"))[0]).not.toHaveProperty("reaction");
      expect(model.requests).toHaveLength(requests);
      expect((await f.json("/api/conversations")).items).toHaveLength(1);
      expect((await f.json("/api/goals")).goals).toHaveLength(0);
      expect(f.opened).toEqual([]);
    }, discoverySettings, { name: "native-discovery", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 90_000);

for (const width of [1200, 390]) {
  test(`FI-01a/c: a contradictory Feed acknowledgement keeps the original editor at ${width}`, () => fixture(async f => {
    const { model, list } = await discoveryConversation(f);
    const requests = model.requests.length, posts = await list("feed"), ideas = await list("ideas");
    const phone = width < 600, text = "An evening at the café.\n附上来源。";
    const page = await f.open(phone ? f.phone : f.mac, width, { hash: "#/feed", dark: true, touch: phone, language: phone ? "zh" : "en" });
    try {
      const editor = page.getByTestId("feed-prompt-editor"), field = page.getByTestId("feed-prompt-input");
      const check = page.getByTestId("feed-prompt-check"), error = page.getByTestId("feed-prompt-error");
      const writes: unknown[] = [];
      let reads = 0;
      await page.route("**/api/feed/prompt", async route => {
        writes.push(route.request().postDataJSON());
        const response = await route.fetch();
        await route.fulfill({ response, json: { text: phone ? text : text.normalize("NFD"), revision: phone ? 1 : 2 } });
      });
      await page.getByTestId("feed-prompt-edit").click();
      await field.fill(text);
      await page.route("**/api/feed?*", async route => {
        if (new URL(route.request().url()).searchParams.get("limit") !== "1") return route.continue();
        if (++reads === 1) return route.fulfill({ status: 503, json: { error: "Read interrupted" } });
        await route.continue();
      });
      await page.getByTestId("feed-prompt-save").click();
      await page.waitForFunction(() => !document.querySelector('[data-testid="feed-prompt-editor"][aria-busy="true"]'));
      expect(writes).toEqual([{ expectedRevision: 1, text }]);
      expect((await f.json("/api/feed")).prompt).toEqual({ text, revision: 2 });
      expect(await check.isVisible()).toBeTrue();
      expect(await field.isEditable()).toBeFalse();
      expect(await field.inputValue()).toBe(text);
      expect(await focused(page)).toBe("feed-prompt-check");
      await shot(page, `check-${width}`);
      await check.click();
      await error.filter({ hasText: phone ? "暂时" : "Couldn’t" }).waitFor();
      expect(await field.inputValue()).toBe(text);
      expect(await check.isEnabled()).toBeTrue();
      expect(await page.getByTestId("feed-prompt-save").isVisible()).toBeFalse();
      expect(await error.evaluate(node => {
        const sheet = node.closest("dialog")!.getBoundingClientRect(), line = document.createRange();
        line.selectNodeContents(node);
        const text = line.getBoundingClientRect();
        return text.left >= sheet.left + 16 && text.right <= sheet.right - 16 && text.bottom < sheet.bottom;
      })).toBeTrue();
      await shot(page, `read-failed-${width}`);
      await check.click();
      await editor.waitFor({ state: "detached" });
      expect([reads, writes.length]).toEqual([2, 1]);
      expect(await page.getByTestId("feed-prompt-text").textContent()).toBe(text);
      expect(await list("feed")).toEqual(posts);
      expect(await list("ideas")).toEqual(ideas);
      expect((await f.json("/api/feed")).generation).toBeNull();
      expect(model.requests).toHaveLength(requests);
    } finally { await page.context().close(); }
  }, discoverySettings, { name: "checked-feed" }), 60_000);
}

test("FI-01b: an unrecorded change needs a new Save and a later match needs explicit Reload", () => fixture(async f => {
  const page = await f.open(f.mac, 1200, { hash: "#/feed" });
  try {
    const read = async () => (await f.json<{ prompt: { revision: number; text: string } }>("/api/feed")).prompt;
    const initial = await read(), proposed = "Weekends only";
    const field = page.getByTestId("feed-prompt-input"), save = page.getByTestId("feed-prompt-save");
    const check = page.getByTestId("feed-prompt-check"), reload = page.getByTestId("feed-prompt-reload");
    let writes = 0;
    await page.route("**/api/feed/prompt", async route => {
      if (++writes === 1) return route.fulfill({ status: 503, json: { error: "Before commit" } });
      const response = await route.fetch();
      await route.fulfill({ response, json: {} });
    });
    await page.getByTestId("feed-prompt-edit").click();
    expect(await save.isDisabled()).toBeTrue();
    await field.fill("  ");
    expect(await save.isDisabled()).toBeTrue();
    await field.fill(proposed);
    await save.click();
    await check.click();
    await save.waitFor();
    expect(await field.inputValue()).toBe(proposed);
    expect(await field.isEditable()).toBeTrue();
    expect(await read()).toEqual(initial);
    expect(writes).toBe(1);
    await shot(page, "still-editable");
    await save.click();
    await check.waitFor();
    expect(await read()).toEqual({ text: proposed, revision: 2 });
    await f.json("/api/feed/prompt", "PATCH", { expectedRevision: 2, text: "Another plan" });
    await f.json("/api/feed/prompt", "PATCH", { expectedRevision: 3, text: proposed });
    await page.route("**/api/feed?limit=1&*", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }), { times: 1 });
    await check.click();
    await page.getByTestId("feed-prompt-error").filter({ hasText: "Couldn’t read" }).waitFor();
    expect(await field.isEditable()).toBeFalse();
    expect(await save.isVisible()).toBeFalse();
    await check.click();
    await reload.waitFor();
    expect(await field.isEditable()).toBeFalse();
    expect(await save.isVisible()).toBeFalse();
    await shot(page, "peer-change");
    await reload.click();
    await page.getByTestId("dialog-cancel").click();
    expect(await field.inputValue()).toBe(proposed);
    await f.json("/api/feed/prompt", "PATCH", { expectedRevision: 4, text: "Autumn walks" });
    await reload.click();
    await page.getByTestId("dialog-confirm").click();
    await save.waitFor();
    expect(await field.inputValue()).toBe("Autumn walks");
    expect(await save.isDisabled()).toBeTrue();
    expect(writes).toBe(2);
    await page.keyboard.press("Escape");
    await page.getByTestId("feed-prompt-editor").waitFor({ state: "detached" });
    expect(await read()).toEqual({ revision: 5, text: "Autumn walks" });
    expect((await f.json("/api/conversations")).items).toHaveLength(0);
  } finally { await page.context().close(); }
}, discoverySettings, { name: "feed-conflict" }), 60_000);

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
        await phone.getByTestId("feed-prompt-cancel").click();
        await phone.getByTestId("dialog-confirm").click();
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

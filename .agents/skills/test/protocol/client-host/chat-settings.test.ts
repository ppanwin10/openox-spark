import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callTool, newChat, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, noSideScroll, shot, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const flags = { OPENOX_CHAT_SETTINGS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1",
  OPENOX_PROACTIVE_AGENT: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_EVIDENCE_ONLY: "1" };
const isolated = { browser: false, name: "settings-actions" };
const setupFlags = { ...flags, OPENOX_NATIVE_APPS: "1", OPENOX_UI_POLISH: "1", OPENOX_SETUP_SETTINGS: "1",
  OPENOX_NATIVE_MODEL_SETTINGS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_MODEL_USAGE: "1" };
const setupPath = "/api/settings/setup", sourcesPath = "/api/repositories?review=1";

test("NXW-544–546 checked setup only renames the reviewed shared Workspace", () => fixture(async f => {
  const model = await useModel(f), main = await f.json("/api/conversations/main", "POST", {});
  const before = await f.json("/api/settings"), agent = await f.json("/api/identity"), rules = await f.json("/api/permissions");
  const response = await f.api(setupPath);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const original = await response.json(), review = original.review;
  expect(original).toEqual({ review: { scope: { connection: before.profile.id, device: expect.any(String), epoch: before.contentEpoch },
    revision: expect.any(String), name: before.profile.name }, host: { name: before.host.id, version: before.host.version }, local: false, outside: false });
  const change = (name: unknown, prior = review) => f.api(setupPath, "PATCH", { name, review: prior });
  for (const name of ["", "  ", "a\nb", "a\u0000b", "🐈".repeat(31), ["Not a string"]]) expect((await change(name)).status).toBe(400);
  expect((await f.api(setupPath, "PATCH", { name: "Garden", review, model: {} })).status).toBe(400);
  for (const field of [{ device: "another" }, { connection: crypto.randomUUID() }, { epoch: review.scope.epoch + 1 }]) {
    expect((await change("Other", { ...review, scope: { ...review.scope, ...field } })).status).toBe(409);
  }
  expect(await f.json(setupPath)).toEqual(original);
  const edits = await Promise.all([change("  Garden  "), change("Terrace")]);
  expect(edits.map(row => row.status).sort()).toEqual([200, 409]);
  const latest = await f.json(setupPath);
  expect(latest.review.name).toBe(edits[0].ok ? "Garden" : "Terrace");
  expect(latest.review.revision).not.toBe(review.revision);
  await f.json("/api/settings/profile", "PUT", { name: review.name });
  expect((await change("Old name")).status).toBe(409);
  const again = await f.json(setupPath);
  const good = "🐈".repeat(30);
  expect((await change(good, again.review)).status).toBe(200);
  expect((await f.json("/api/settings")).profile).toEqual({ ...before.profile, name: good });
  expect((await f.json("/api/settings")).defaultModel).toEqual(before.defaultModel);
  expect(await f.json("/api/identity")).toEqual(agent);
  expect(await f.json("/api/permissions")).toEqual(rules);
  expect((await f.json("/api/conversations/main")).id).toBe(main.id);
  const saved = await f.json(setupPath);
  await f.restart();
  expect((await f.json(setupPath)).review.name).toBe(good);
  expect((await change("Before restart", saved.review)).status).toBe(409);
  expect(model.requests).toEqual([]);
  expect(f.opened).toEqual([]);
}, setupFlags, isolated), 40_000);

test("NXW-547/556 repository review omits private diagnostics and keeps disabled and missing sources distinct", () => fixture(async f => {
  const folder = join(f.host.paths.profiles, f.host.profile.id, "vm", "state");
  await writeFile(join(folder, "repositories.json"), JSON.stringify({ repositories: [
    { id: "garden-tools", name: "Garden tools", url: "https://tools.example.invalid/private.git", enabled: false, syncedAt: null,
      commit: null, error: "private path marker" },
  ], selections: {} }));
  const response = await f.api(sourcesPath);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.scope).toEqual((await f.json(setupPath)).review.scope);
  expect(body.repositories.map((entry: { id: string }) => entry.id)).toEqual(["bundled", "local", "garden-tools"]);
  expect(body.repositories[2]).toMatchObject({ name: "Garden tools", enabled: false, failed: true, kind: "git" });
  expect(JSON.stringify(body)).not.toContain("private");
  expect(JSON.stringify(body)).not.toContain(f.host.paths.data);
  expect(JSON.stringify(body)).not.toContain("https:");
  expect((await f.api(sourcesPath, "POST", {})).status).toBe(405);
  for (const path of [sourcesPath, setupPath]) expect((await f.api(path, "GET", undefined, { origin: "https://other.example.invalid" })).ok).toBeFalse();
  process.env.OPENOX_SETUP_SETTINGS = "0";
  expect((await f.json("/api/settings")).features.setupSettings).toBeUndefined();
  expect((await f.api(sourcesPath)).status).toBe(404);
  expect((await f.api(setupPath)).status).toBe(404);
  expect((await f.json("/api/repositories")).repositories).toHaveLength(3);
  expect(f.opened).toEqual([]);
  expect(f.hits).toEqual([]);
}, setupFlags, isolated), 30_000);

test.if(process.platform === "darwin")("NXW-548/556 paired setup and counts match the original owner after a peer change", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-agent-"));
  try {
    const executable = await workspaceCaller(work, "workspace-identity");
    for (const on of [true, false]) await fixture(async f => {
      const model = await useModel(f);
      const before = await f.json("/api/settings"), original = await f.json("/api/identity");
      const input = { origin: f.origin, cookie: f.phone, peer: f.mac, work, connection: f.host.profile.id, action: on ? "setup" : "setup-off" };
      const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 35000 });
      const result = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(result.trim()).toBe(input.action);
      const after = await f.json("/api/settings");
      expect(after.profile).toEqual({ ...before.profile, name: on ? "Garden" : before.profile.name });
      expect(after.defaultModel).toEqual(before.defaultModel);
      expect(await f.json("/api/identity")).toEqual(original);
      expect(model.requests).toEqual([]);
    }, { ...setupFlags, OPENOX_SETUP_SETTINGS: on ? "1" : "0" }, isolated);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 100_000);

for (const touch of [false, true]) test(`NXW-549/550 Workspace input and connection checks recover on ${touch ? "touch" : "desktop"}`, () =>
  fixture(async f => {
    const model = await useModel(f), original = await f.json("/api/settings");
    const page = await f.open(touch ? f.phone : f.mac, touch ? 375 : 1280, { language: touch ? "zh" : "en", touch, dark: touch });
    const id = (key: string) => page.getByTestId(key), field = id("profile-name"), dialog = id("profile-dialog");
    const go = (tab: string) => page.evaluate(value => { location.hash = "#/settings/" + value; }, tab);
    let lost = false, wrong = false, writes = 0;
    try {
      page.setDefaultTimeout(5500);
      await id("composer-input").fill("Keep this draft");
      await page.route(f.origin + setupPath, async route => {
        if (route.request().method() === "PATCH") {
          writes++;
          const response = await route.fetch();
          if (lost && response.ok()) return route.fulfill({ status: 503, json: { error: "Reply lost" } });
          return route.fulfill({ response });
        }
        if (wrong) {
          const body = await (await route.fetch()).json();
          body.review.scope.device = "other";
          return route.fulfill({ json: body });
        }
        await route.continue();
      });
      await go("profile");
      await id("profile-edit").click();
      await field.fill("  ");
      await id("dialog-confirm").click();
      await id("dialog-error").waitFor();
      expect(writes).toBe(0);
      await field.fill("Review name");
      await f.json("/api/settings/profile", "PUT", { name: "Saved by another device" });
      await id("dialog-confirm").click();
      await id("dialog-error").waitFor();
      expect(await field.inputValue()).toBe("Review name");
      expect((await f.json("/api/settings")).profile.name).toBe("Saved by another device");
      await shot(page, "setup-conflict-" + touch);
      await id("dialog-cancel").click();
      await id("dialog").getByTestId("dialog-confirm").click();
      await dialog.waitFor({ state: "detached" });
      await id("profile-name-row").filter({ hasText: "Saved by another device" }).waitFor();
      await id("profile-edit").click();
      await field.fill("Shared garden");
      lost = true;
      const before = writes;
      await id("dialog-confirm").click();
      await id("dialog-confirm").filter({ hasText: touch ? "查看结果" : "Check result" }).waitFor();
      expect(await field.isEditable()).toBeFalse();
      await shot(page, "setup-missing-" + touch);
      await id("dialog-confirm").click();
      await dialog.waitFor({ state: "detached" });
      await id("profile-name-row").filter({ hasText: "Shared garden" }).waitFor();
      expect(writes - before).toBe(1);
      await go("connections");
      await id("connection-test").waitFor();
      wrong = true;
      await id("connection-test").click();
      await id("connection-host").filter({ hasText: touch ? "无法确认" : "Couldn’t confirm" }).waitFor();
      wrong = false;
      await id("connection-test").click();
      await id("connection-host").filter({ hasText: touch ? "刚刚检查过" : "checked just now" }).waitFor();
      await shot(page, "setup-host-" + touch);
      expect(await noSideScroll(page)).toBeTrue();
      await id("settings-close").click();
      expect(await id("composer-input").inputValue()).toBe("Keep this draft");
      expect((await f.json("/api/settings")).defaultModel).toEqual(original.defaultModel);
      expect(model.requests).toEqual([]);
    } finally { await page.context().close(); }
  }, setupFlags), 60_000);

test("NXW-551/557 opening measured usage must not request a provider check", () => fixture(async f => {
  await useModel(f);
  const page = await f.open(f.mac, 1280), id = (key: string) => page.getByTestId(key);
  let checks = 0;
  try {
    await page.route(f.origin + "/api/settings", async route => {
      const page = await (await route.fetch()).json();
      const configured = page.providers.find((entry: { configured: boolean }) => entry.configured);
      expect(configured.connectionId).toBeTruthy();
      configured.reports = true;
      await route.fulfill({ json: page });
    });
    await page.route("**/api/settings/connections/*/check", async route => {
      checks++;
      await route.fulfill({ status: 503, json: { error: "Provider not contacted" } });
    });
    await page.reload();
    await id("composer-input").waitFor();
    await page.evaluate(() => { location.hash = "#/settings/general"; });
    await id("muse-advanced-usage").click();
    await id("usage-periods").waitFor({ timeout: 4500 });
    expect(checks).toBe(0);
    const refresh = page.locator('[data-testid^="usage-check-connection-"]');
    await refresh.waitFor({ timeout: 3500 });
    expect(await refresh.innerText()).toContain("DeepSeek");
    await refresh.click();
    expect(await f.until(async () => checks, n => n > 0)).toBe(1);
    await page.locator('[data-testid="settings-back"]:visible').click();
    await id("muse-advanced-usage").waitFor();
  } finally { await page.context().close(); }
}, setupFlags), 35_000);

test("NXW-551 advanced destinations focus a review, preserve repository input and issue no operation", () => fixture(async f => {
  const page = await f.open(f.mac, 1280, { hash: "#/settings/about?review=storage" });
  const id = (key: string) => page.getByTestId(key), writes: string[] = [];
  const go = (tab: string) => page.evaluate(value => { location.hash = "#/settings/" + value; }, tab);
  const focused = (key: string) => page.waitForFunction(value => !location.hash.includes("?") &&
    document.activeElement?.getAttribute("data-testid") === value, key);
  try {
    page.setDefaultTimeout(5500);
    await focused("about-storage-copy");
    page.on("request", req => {
      if (req.method() !== "GET" && /\/api\/(settings|repositories|devices|providers|logout)/.test(req.url())) writes.push(req.method());
    });
    let copies = 0;
    await page.exposeFunction("copyObserved", () => copies++);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: Reflect.get(window, "copyObserved") } }));
    await go("about?review=new");
    await focused("whats-new-row");
    expect(await id("whats-new").count()).toBe(0);
    await go("profile?review=import");
    await focused("import-conversation");
    await go("profile?review=skills");
    await focused("skill-upload");
    await go("connections?review=pair");
    await focused("connection-pair");
    await go("connections?review=outside");
    await focused("outside-configure");
    await go("repositories?review=add");
    await focused("repository-url");
    const field = id("repository-url");
    await field.fill("https://demo.example.invalid/garden");
    await f.json("/api/settings/profile", "PUT", { name: "Updated on a peer" });
    await go("about?review=storage");
    await page.waitForFunction(() => !location.hash.includes("?"));
    expect(await field.inputValue()).toBe("https://demo.example.invalid/garden");
    await field.fill("");
    await go("about?review=storage&copy=1");
    await id("about-storage").waitFor();
    expect(await id("about-storage-copy").evaluate(n => n === document.activeElement)).toBeFalse();
    await go("about?review=storage");
    await focused("about-storage-copy");
    expect(copies).toBe(0);
    expect(writes).toEqual([]);
    expect(f.opened).toEqual([]);
  } finally { await page.context().close(); }
}, setupFlags), 45_000);

const storeFlags = { OPENOX_NATIVE_APPS: "1", OPENOX_UI_POLISH: "1", OPENOX_STORE_SETTINGS: "1", OPENOX_BROWSER_JOBS: "1" };
const reviewedStore = "/api/passwords?review=1";
const exampleSite = "https://a-long-store-name-for-testing-wrapped-labels.example.invalid";
async function addWebsite(f: Fixture, site = exampleSite) {
  const id = crypto.randomUUID(), username = crypto.randomUUID(), password = crypto.randomUUID();
  const result = await f.json("/api/passwords", "POST", { id, requestId: crypto.randomUUID(), username, password, url: site + "/private-path" });
  expect(result.inputApplied).toBeTrue();
  return { id, site, username, password };
}

test("NXW-513/520 Secure store offers current website metadata, not login values or an unlocked computer", () => fixture(async f => {
  const empty = await f.json(reviewedStore);
  expect(empty).toMatchObject({ available: true, passwords: [], macLogin: "off", scope: { connection: f.host.profile.id, epoch: f.host.contentEpoch } });
  const row = await addWebsite(f), second = await addWebsite(f, "https://another.example.invalid");
  const response = await f.api(reviewedStore);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const value = await response.json(), serialized = JSON.stringify(value);
  for (const login of [row, second]) {
    expect(serialized).not.toContain(login.username);
    expect(serialized).not.toContain(login.password);
  }
  expect(serialized).not.toContain("private-path");
  const original = await f.json("/api/passwords");
  expect(value).toEqual({ ...original, scope: empty.scope, macLogin: "off" });
  expect(value.passwords).toEqual([row, second].map(({ id, site }) => ({ id, site, revision: 1, connectedServices: 0 })));
  expect((await f.api(reviewedStore, "POST", {})).status).toBe(405);
  expect((await f.api(reviewedStore+"&extra=1")).status).toBe(400);
  expect((await f.api(reviewedStore,"GET",undefined,{origin:"https://unrelated.example.invalid"})).ok).toBeFalse();
  process.env.OPENOX_STORE_SETTINGS = "0";
  expect((await f.api(reviewedStore)).status).toBe(404);
  expect((await f.json("/api/settings")).features.storeSettings).toBeUndefined();
  expect(await f.json("/api/passwords")).toEqual(original);
  expect(f.opened).toEqual([]);
},storeFlags,isolated),30_000);

test.if(process.platform === "darwin")("NXW-514/520 paired Secure store reads only origin metadata from the same direct Host", async () => {
  const work = await mkdtemp(join(tmpdir(),"native-agent-"));
  try {
    const executable = await workspaceCaller(work,"workspace-identity");
    for (const enabled of [true,false]) await fixture(async f => {
      const model = await useModel(f), row = await addWebsite(f), before = await f.json("/api/passwords");
      const input = { origin:f.origin,cookie:f.phone,peer:f.mac,connection:f.host.profile.id,work,action:enabled ? "store" : "store-off" };
      const child = Bun.spawn([executable], { stdin:new Blob([JSON.stringify(input)]), stdout:"pipe", stderr:"inherit",timeout:35000 });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output.trim()).toBe(enabled ? `settings/secrets?review=website&id=${row.id}&revision=1` : "store-off");
      expect(await f.json("/api/passwords")).toEqual(before);
      expect(model.requests).toHaveLength(0);
      expect(f.opened).toEqual([]);
    },{ ...storeFlags, OPENOX_STORE_SETTINGS: enabled ? "1" : "0" },isolated);
  } finally { await rm(work,{recursive:true,force:true}); }
},100_000);

for (const phone of [false,true]) test(`NXW-515/516/519 Secure store opens only a reviewed row and leaves protected forms alone on ${phone ? "touch" : "desktop"}`, () =>
  fixture(async f => {
    const first = await addWebsite(f), second = await addWebsite(f);
    const model = await useModel(f), before = await f.json("/api/passwords");
    const page = await f.open(phone ? f.phone : f.mac,phone ? 375 : 1280,{language:phone ? "zh":"en",dark:phone,touch:phone});
    const id = (key: string) => page.getByTestId(key), changes: string[] = [];
    const go = (query: string) => page.evaluate(value => { location.hash = "#/settings/secrets?review=" + value; },query);
    const row = id("muse-password-"+second.id), input = id("muse-password-url");
    try {
      await id("composer-input").fill("Keep the unsent note");
      page.on("request", r => { if (r.method() !== "GET" && /\/api\/(passwords|secrets|browser-extensions|computer)/.test(r.url())) changes.push(r.method()); });
      await go("website&id="+second.id+"&revision=1");
      await row.waitFor({timeout:4500});
      expect(await row.getByTestId("muse-password-menu").evaluate(node => node===document.activeElement)).toBeTrue();
      expect(await id("muse-password-"+first.id).count()).toBe(1);
      await id("settings").evaluate(node => Promise.allSettled(node.getAnimations().map(animation => animation.finished)).then(() => {}));
      const control = await row.getByTestId("muse-password-menu").evaluate(node => Math.min(node.clientWidth, node.clientHeight));
      expect(control).toBeGreaterThanOrEqual(44);
      expect(await row.evaluate(node => getComputedStyle(node.parentElement!).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
      await shot(page,"store-rows-"+phone);
      expect(await noSideScroll(page)).toBeTrue();
      await go("add");
      await input.waitFor({timeout:4500});
      expect(new URL(page.url()).hash).toBe("#/settings/secrets");
      expect(await id("muse-password-submit").isDisabled()).toBeTrue();
      expect(await id("muse-password-password").getAttribute("type")).toBe("password");
      await shot(page,"store-blank-"+phone);
      await input.fill("https://draft.example.invalid");
      await go("advanced");
      await page.waitForURL(url => url.hash === "#/settings/secrets",{timeout:4000});
      expect(await input.inputValue()).toBe("https://draft.example.invalid");
      await id("muse-password-cancel").click();
      await row.waitFor();
      await go("extensions");
      await id("browser-extensions-empty").waitFor({timeout:4000});
      await page.waitForURL(url => url.hash === "#/settings/secrets",{timeout:4000});
      await go("website&id="+second.id+"&revision=2");
      await id("store-row-changed").waitFor();
      expect(await row.getByTestId("muse-password-menu").evaluate(node => node===document.activeElement)).toBeFalse();
      await go("add&unexpected=1");
      await page.waitForURL(url => url.hash === "#/settings/secrets",{timeout:4000});
      await row.waitFor();
      expect(await input.count()).toBe(0);
      await go("advanced");
      await id("secret-add").waitFor();
      await page.locator('[data-testid="settings-back"]:visible').click();
      await row.waitFor();
      await id("settings-close").click();
      expect(await id("composer-input").inputValue()).toBe("Keep the unsent note");
      expect(changes).toEqual([]);
      expect(await f.json("/api/passwords")).toEqual(before);
      expect(model.requests).toEqual([]);
      expect(f.opened).toEqual([]);
    } finally { await page.context().close(); }
  },storeFlags),60_000);

test("NXW-516/517 a removed origin never targets a newer login with the same name, even after retry", () => fixture(async f => {
  const first = await addWebsite(f);
  await f.json(`/api/passwords/${first.id}`,"DELETE",{ requestId:crypto.randomUUID(), confirm:true, expectedRevision:1 });
  const current = await addWebsite(f);
  const page = await f.open(f.mac,1280,{hash:`#/settings/secrets?review=website&id=${first.id}&revision=1`});
  try {
    await page.getByTestId("store-row-changed").waitFor({timeout:4000});
    expect(await page.getByTestId("muse-password-menu").evaluate(node => node===document.activeElement)).toBeFalse();
    expect(await page.getByTestId("muse-password-"+current.id).innerText()).toContain(current.site);
    expect(await page.getByTestId("muse-password-form").count()).toBe(0);
    await f.json(`/api/passwords/${current.id}`,"DELETE",{ requestId:crypto.randomUUID(), confirm:true, expectedRevision:1 });
    await page.getByTestId("muse-password-empty").waitFor({timeout:5000});
    expect(await page.getByTestId("store-row-changed").count()).toBe(0);
  } finally { await page.context().close(); }
},storeFlags),30_000);

test("NXW-516/517 no Add after a changed scope, unavailable read or an earlier unconfirmed submission", () => fixture(async f => {
  const page = await f.open(f.mac,1280), id = (key: string) => page.getByTestId(key);
  try {
    await id("composer-input").waitFor();
    let invalid = true;
    await page.route("**/api/passwords?review=1",async route => {
      if (!invalid) return route.continue();
      const result = await (await route.fetch()).json();
      result.scope.device = "peer";
      await route.fulfill({json:result});
    });
    await page.evaluate(() => { location.hash="#/settings/secrets?review=add"; });
    await id("muse-password-error").waitFor({timeout:4500});
    expect(await id("muse-password-add").isDisabled()).toBeTrue();
    expect(await id("muse-password-empty").count()).toBe(0);
    invalid = false;
    await id("muse-password-retry").click();
    await id("muse-password-empty").waitFor();
    expect(await id("muse-password-form").count()).toBe(0);
    const settings = await f.json("/api/settings");
    await page.evaluate(key => {
      sessionStorage.setItem(key,JSON.stringify({ id:crypto.randomUUID(),requestId:crypto.randomUUID(),operation:"add",expectedRevision:0 }));
      location.hash="#/settings/secrets?review=add";
    },`ox.password-request.${settings.host.id}.${settings.profile.id}`);
    await id("muse-password-unknown").waitFor({timeout:4500});
    expect(await id("muse-password-form").count()).toBe(0);
    expect((await f.json("/api/passwords")).passwords).toEqual([]);
  } finally { await page.context().close(); }
},storeFlags),40_000);

async function ask(f: Fixture, model: Model, id: number, action: string, fields: object, answer?: "Approve" | "Deny") {
  const tool = "ox_settings_" + action;
  let offered = false, called = false;
  model.plan = (request: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }) => {
    const names = request.tools?.map(t => t.function.name) ?? [];
    if (names.length === 1 && names.includes("ox_evidence_route")) return callTool("ox_evidence_route", { kind: "direct", language: "en" });
    if (called || !names.includes(tool)) return completions("Check the result.");
    offered = true;
    called = true;
    return callTool(tool, { purpose: "Review this setting", ...fields });
  };
  const path = `/api/conversations/${id}`;
  await f.json(`${path}/messages`, "POST", { text: `Please ${action} for this workspace.` });
  const state = await f.until(() => view(f, id), result => result.pendingPrompt || !result.busy);
  expect(offered).toBe(true);
  if (answer) {
    expect(state.pendingPrompt?.options).toEqual(["Approve", "Deny"]);
    await f.json(`${path}/respond`, "POST", { promptId: state.pendingPrompt.id, answer });
  } else expect(state.pendingPrompt).toBeUndefined();
  const finished = await f.until(() => view(f, id), result => !result.busy);
  expect(finished.busy).toBe(false);
  return JSON.stringify(finished.blocks);
}

test("NAC-01 changing the exact default requires approval and does not retarget this chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const current = (await f.json("/api/settings")).defaultModel;
    const choice = { ...current, modelId: "deepseek-v4-pro" };
    await ask(f, model, chat, "chooseModel", { model: choice }, "Deny");
    expect((await f.json("/api/settings")).defaultModel).toEqual(current);
    await ask(f, model, chat, "chooseModel", { model: choice }, "Approve");
    expect((await f.json("/api/settings")).defaultModel).toMatchObject(choice);
    expect((await view(f, chat)).summary.model).toEqual(current);
    await ask(f, model, chat, "chooseModel", { model: { ...choice, connectionId: crypto.randomUUID() } });
    expect((await f.json("/api/settings")).defaultModel).toMatchObject(choice);
  }, flags, isolated);
}, 40_000);

test("NAC-02 pause a connector, reload and resume without deleting or detaching its definition", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const domain = "github.com";
    const detail = () => f.json(`/api/connectors/${domain}`);
    const before = await detail();
    await ask(f, model, id, "connector", { domain, enabled: false }, "Approve");
    expect(await detail()).toMatchObject({ domain, definition: before.definition, revision: before.revision + 1, status: { state: "paused", connected: false } });
    await f.restart();
    expect((await detail()).status.state).toBe("paused");
    await ask(f, model, id, "connector", { domain, enabled: true }, "Approve");
    expect(await detail()).toMatchObject({ domain, definition: before.definition, revision: before.revision + 2, status: before.status });
  }, flags, isolated);
}, 40_000);

test("NXW-19 an old deletion cannot remove a changed personal skill or its resources", async () => {
  await fixture(async f => {
    const name = "route-notes", path = `/api/skills/${name}`;
    await f.json("/api/skills", "POST", { name, description: "Review the route.", instructions: "Check opening times." });
    const remove = (expectedRevision: string, confirm = true) => f.api(path + "/personal", "DELETE", { expectedRevision, confirm });
    const original = await f.json(path);
    expect(original.removalRevision).toBeString();
    expect((await f.api(path + "/personal", "DELETE", { expectedRevision: original.removalRevision, confirm: true },
      { "x-openox-content-epoch": String(f.host.contentEpoch + 1) })).status).toBe(409);
    expect((await remove(original.removalRevision, false)).status).toBe(400);
    await f.host.profile.writeFile(`skills/${name}/references/walk.md`, "Review the footbridge.");
    expect((await remove(original.removalRevision)).status).toBe(409);
    const latest = await f.json(path);
    expect(latest.removalRevision).not.toBe(original.removalRevision);
    expect((await f.host.profile.textSnapshot(`skills/${name}/references/walk.md`)).text).toBe("Review the footbridge.");
    expect((await f.api("/api/skills/visualize/personal", "DELETE", { confirm: true, expectedRevision: latest.removalRevision })).status).toBe(404);
    expect(await (await remove(latest.removalRevision)).json()).toEqual({ deleted: true });
    expect((await f.api(path)).status).toBe(404);
  }, { ...flags, OPENOX_LEARNED_SKILLS: "1", OPENOX_SKILLS_FROM_HISTORY: "1", OPENOX_PERSONAL_LEARNING: "1" }, isolated);
}, 30_000);

test("NXW-20 pause on a paired phone, resume in chat and refuse the old detail without signing in", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const domain = "github.com", path = `/api/connectors/${domain}`;
    const original = await f.json(path);
    const page = await f.open(f.phone, 390, { touch: true, dark: true, language: "zh", hash: `#/settings/services?connector=${domain}` });
    const action = page.getByTestId("connector-use"), confirm = page.getByTestId("connector-confirm-use");
    const change = { enabled: false, expectedProof: original.spaceGrant.proof, confirm: true };
    try {
      await action.tap({ timeout: 5_000 });
      await page.getByTestId("connector-cancel").tap();
      expect((await f.json(path)).revision).toBe(original.revision);
      await action.tap();
      await shot(page, "nxw20-confirm");
      await confirm.tap();
      await page.getByTestId("connector-status").filter({ hasText: "暂停" }).waitFor({ timeout: 5_000 });
      expect(await f.json(path)).toMatchObject({ definition: original.definition, revision: original.revision + 1, status: { state: "paused" } });
      await shot(page, "nxw20-paused");
      expect(await page.getByTestId("connector-connect").count()).toBe(0);
      expect(await action.innerText()).toBe("恢复使用");
      await ask(f, model, id, "connector", { domain, enabled: true }, "Approve");
      expect((await f.api(path + "/enabled", "PUT", change)).status).toBe(409);
      expect((await f.api(path + "/enabled", "PUT", { ...change, confirm: false })).status).toBe(400);
      expect(await f.json(path)).toMatchObject({ revision: original.revision + 2, status: original.status, definition: original.definition });
      expect(f.opened).toEqual([]);
    } finally { await page.context().close(); }
  }, flags);
  await fixture(async f => {
    const path = "/api/connectors/github.com";
    expect((await f.json(path)).canSetUse).toBeUndefined();
    expect((await f.api(path + "/enabled", "PUT", {})).status).toBe(404);
  }, { ...flags, OPENOX_CHAT_SETTINGS: "0" }, isolated);
}, 60_000);

const reviewFlags = { ...flags, OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_CONNECTOR_REVIEW: "1" };

test("NXW-344–347 the connector name and action differ; a peer pause wins over the old Connect button", async () => {
  await fixture(async f => {
    const path = "/api/connectors/github.com", original = await f.json(path);
    const page = await f.open(f.phone, 375, { hash: "#/settings/services", touch: true });
    const search = page.getByTestId("connector-search"), detail = page.getByTestId("connector-detail");
    const row = page.locator('[data-testid="connector-row"][data-domain="github.com"]');
    const action = row.getByTestId("connector-row-action"), review = page.getByTestId("connector-review");
    const writes: string[] = [];
    page.on("request", r => { if (r.method() !== "GET" && new URL(r.url()).pathname.startsWith("/api/connectors")) writes.push(r.method()); });
    try {
      await search.fill("github.com");
      await row.getByTestId("connector-open").tap();
      await detail.waitFor();
      expect(await review.count()).toBe(0);
      await page.getByTestId("settings-back").tap();
      expect(await search.inputValue()).toBe("github.com");
      await action.tap();
      expect(await review.innerText()).toContain(original.destination ?? original.domain);
      await page.getByTestId("connector-cancel").tap();
      await detail.waitFor();
      await page.getByTestId("settings-back").tap();
      await page.route(`**${path}`, async route => {
        await f.json(path + "/enabled", "PUT", { enabled: false, expectedProof: original.spaceGrant.proof, confirm: true });
        await route.continue();
      }, { times: 1 });
      await action.tap();
      await detail.or(review).waitFor({ timeout: 5_000 });
      expect(await review.count()).toBe(0);
      expect(await page.getByTestId("connector-use").innerText()).toBe("Resume connector");
      await page.getByTestId("settings-back").tap();
      expect(await action.innerText()).toBe("View");
      await action.tap();
      await detail.waitFor();
      expect(await page.getByTestId("connector-connect").count()).toBe(0);
      expect(writes).toEqual([]);
      expect(f.opened).toEqual([]);
      expect(await f.json(path)).toMatchObject({ revision: original.revision + 1, definition: original.definition, status: { state: "paused", connected: false } });
    } finally { await page.context().close(); }
  }, reviewFlags);
}, 40_000);

test("NXW-348/349 a named setup review can be opened, never submitted, by navigation", async () => {
  const plain = "#/settings/services?connector=github.com", setup = plain + "&review=setup";
  await fixture(async f => {
    const path = "/api/connectors/github.com", original = await f.json(path);
    for (const phone of [false, true]) {
      const page = await f.open(phone ? f.phone : f.mac, phone ? 390 : 1280,
        { hash: phone ? plain : setup, touch: phone, dark: phone, language: phone ? "zh" : "en" });
      try {
        if (phone) {
          await page.getByTestId("connector-detail").waitFor();
          await page.evaluate(hash => { location.hash = hash; }, setup);
        }
        const review = page.getByTestId("connector-review");
        await review.waitFor({ timeout: 5_000 });
        expect(await review.innerText()).toContain(original.repositoryName ?? original.repository);
        expect(await review.innerText()).toContain(original.destination ?? original.domain);
        expect(await page.locator('input[type="password"]').count()).toBe(0);
        await shot(page, phone ? "nxw348-zh" : "nxw348-en");
        await page.getByTestId("connector-cancel").click();
        await page.getByTestId("connector-detail").waitFor();
        expect(await page.getByTestId("connector-connect").isVisible()).toBeTrue();
        await page.evaluate(hash => { location.hash = hash; }, setup + "&review=setup");
        await page.getByTestId("connector-detail").waitFor({ state: "detached" });
        expect(await review.count()).toBe(0);
      } finally { await page.context().close(); }
    }
    expect(await f.json(path)).toMatchObject({ revision: original.revision, status: original.status });
    expect(f.opened).toEqual([]);
  }, reviewFlags);
  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: setup });
    try {
      await page.getByTestId("settings").waitFor();
      expect(await page.getByTestId("connector-review").count()).toBe(0);
      expect((await f.json("/api/settings?workspace=1")).features.nativeConnectorReview).toBeUndefined();
    } finally { await page.context().close(); }
  }, { ...reviewFlags, OPENOX_NATIVE_CONNECTOR_REVIEW: "0" });
}, 50_000);

test("NXW-347/348 setup navigation cannot bypass an unsupported method or replace a pending request", async () => {
  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: "#/settings/services" });
    const path = "/api/connectors/github.com", original = await f.json(path), settings = await f.json("/api/settings");
    const id = crypto.randomUUID(), key = `ox.connectors.request.${settings.host.id}.${settings.profile.id}`;
    const methods: string[] = [];
    try {
      await page.getByTestId("connector-search").fill("github.com");
      await page.route(`**${path}`, route => route.fulfill({ json: { ...original, setup: { ...original.setup, method: "unsupported" } } }), { times: 1 });
      await page.getByTestId("connector-row-action").press("Enter");
      await page.getByTestId("connector-detail").or(page.getByTestId("connector-review")).waitFor();
      expect(await page.getByTestId("connector-review").count()).toBe(0);
      expect(await page.getByTestId("connector-connect").isDisabled()).toBeTrue();
      await page.route(`**/api/connectors/requests/${id}`, route => {
        methods.push(route.request().method());
        return route.fulfill({ json: { requestId: id, state: "authorizing" } });
      });
      await page.evaluate(({ key, id }) => sessionStorage.setItem(key, JSON.stringify({ requestId: id, domain: "github.com" })), { key, id });
      await page.reload();
      await page.getByTestId("connector-read-result").waitFor();
      await page.evaluate(() => new Promise<void>(resolve => {
        window.addEventListener("hashchange", () => resolve(), { once: true });
        location.hash = "#/settings/services?connector=drive.google.com&review=setup";
      }));
      expect(await page.getByTestId("connector-read-result").isVisible()).toBeTrue();
      expect(methods.length).toBeGreaterThan(0);
      expect(methods.every(method => method === "GET")).toBeTrue();
      expect(f.opened).toEqual([]);
    } finally { await page.context().close(); }
  }, reviewFlags);
}, 40_000);

test("NXW-349a the polished dark review keeps the fact labels and confirmation readable in portrait and landscape", async () => {
  await fixture(async f => {
    const page = await f.open(f.phone, 375, { hash: "#/settings/services?connector=github.com&review=setup", touch: true, dark: true });
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const review = page.getByTestId("connector-review");
      for (const [width, height] of [[375, 812], [812, 375]] as const) {
        await page.setViewportSize({ width, height });
        const ratios = await review.evaluate(root => {
          const light = (color: string) => {
            const [r, g, b] = color.match(/[\d.]+/g)!.map(v => Number(v) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const ratio = (label: Element, surface: Element) => {
            const a = light(getComputedStyle(label).color), b = light(getComputedStyle(surface).backgroundColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          };
          const button = root.querySelector(".button.primary")!;
          return [ratio(button, button), ratio(root.querySelector("dt")!, root.querySelector("dl")!)];
        });
        expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
        expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBeTrue();
      }
      await page.getByTestId("connector-cancel").tap();
      await page.getByTestId("connector-detail").waitFor();
    } finally { await page.context().close(); }
  }, { ...reviewFlags, OPENOX_UI_POLISH: "1" });
}, 40_000);

test("NXW-349b a replaced definition or incompatible setup method cannot carry an earlier Connect forward", async () => {
  await fixture(async f => {
    const path = "/api/connectors/github.com", original = await f.json(path);
    const page = await f.open(f.mac, 1280, { hash: "#/connectors" });
    const detail = page.getByTestId("connector-detail"), review = page.getByTestId("connector-review");
    const connect = page.getByTestId("connector-connect");
    try {
      await page.getByTestId("connector-featured-github.com").click();
      expect(await detail.innerText()).toContain(original.description);
      const changed = { ...original, definition: original.definition + "-new", description: "Updated integration" };
      let current = changed;
      await page.route(`**${path}`, route => route.fulfill({ json: current }));
      for (const next of [changed, { ...changed, description: "Different setup", setup: { ...changed.setup, method: "credentials" } }]) {
        current = next;
        await Promise.all([page.waitForResponse(`**${path}`, { timeout: 5_000 }), connect.click()]);
        await detail.filter({ hasText: next.description }).or(review).waitFor({ timeout: 5_000 });
        expect(await review.count()).toBe(0);
        expect(await detail.innerText()).toContain(next.description);
      }
      expect(await connect.isDisabled()).toBeTrue();
      expect(f.opened).toEqual([]);
    } finally { await page.context().close(); }
  }, reviewFlags);
}, 40_000);

test("NAC-03 trusted handoff opens the requested connector; no automatic sign-in or secret in the request", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const path = "/api/connectors/github.com", original = await f.json(path);
    await ask(f, model, id, "open", { section: "services", domain: "github.com" });
    for (const phone of [false, true]) {
      const page = await f.open(phone ? f.phone : f.mac, phone ? 390 : 1280, { hash: `#/c/${id}`, language: phone ? "zh" : "en", touch: phone, dark: phone });
      await page.getByTestId("chat-open-settings").click({ timeout: 5_000 });
      await page.getByTestId("connector-detail").waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("settings").innerText()).toContain(original.name);
      expect(await page.locator('input[type="password"]:visible').count()).toBe(0);
      await shot(page, phone ? "nac-phone" : "nac-mac");
      await page.context().close();
    }
    expect((await f.json(path)).revision).toBe(original.revision);
    expect(f.opened).toEqual([]);
  }, flags);
}, 40_000);

test("NAC-04 no arbitrary route, temporary chat or gate-off settings capability; explicit initiative pause is shared", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const id = (await f.json("/api/conversations", "POST", { temporary: true })).id;
    expect(await ask(f, model, id, "open", { section: "models" })).not.toContain('"kind":"settings"');
    expect(await ask(f, model, chat, "open", { section: "https://example.test" })).not.toContain('"kind":"settings"');
    const page = await f.open(f.phone, 390, { touch: true, hash: "#/settings/general" });
    const toggle = page.getByTestId("automatic-help-switch");
    await toggle.waitFor({ timeout: 5_000 });
    expect(await toggle.isChecked()).toBe(true);
    await toggle.uncheck();
    expect((await f.until(() => f.json("/api/settings"), settings => settings.quietDiscovery === false)).quietDiscovery).toBe(false);
    await page.context().close();
  }, flags);
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Check my settings" });
    expect((await f.until(() => view(f, id), state => !state.busy)).busy).toBe(false);
    expect(JSON.stringify(model.requests)).not.toContain("ox_settings_");
  }, {}, isolated);
}, 50_000);

test("NXW-01–02 native handoff opens just the named connector and stale Stop cannot cancel a later run", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const page = await f.open(f.phone, 390, { touch: true, hash: "#/settings/services?connector=github.com" });
    await page.getByTestId("connector-detail").waitFor({ timeout: 4_000 });
    expect(await page.getByTestId("connector-detail").innerText()).toContain("GitHub");
    expect(f.opened).toEqual([]);
    await page.context().close();
    model.hold();
    try {
      await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Work on this" });
      const run = await f.until(() => view(f, id), chat => !!chat.runStartedAt);
      expect(run.runStartedAt).toBeGreaterThan(0);
      const stop = `/api/conversations/${id}/stop`;
      expect((await f.api(`${stop}?started=${run.runStartedAt - 1}`, "POST", {})).status).toBe(409);
      expect((await view(f, id)).busy).toBe(true);
      expect(await f.json(`${stop}?started=${run.runStartedAt}`, "POST", {})).toEqual({ wasRunning: true });
    } finally { model.release(); }
  }, { ...flags, OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1" });
}, 30_000);

test("NAC-05 approved choices change only the requested setting; rejected and disabled choices do not write", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    await ask(f, model, id, "change", { automaticHelp: false }, "Approve");
    expect((await f.json("/api/settings")).quietDiscovery).toBe(false);
    await ask(f, model, id, "change", { runLimitMinutes: 120 }, "Deny");
    expect(await f.json("/api/run-limit")).toEqual({ minutes: 60 });
    await ask(f, model, id, "change", { runLimitMinutes: 120 }, "Approve");
    expect(await f.json("/api/run-limit")).toEqual({ minutes: 120 });
    await ask(f, model, id, "change", { finishedLine: true }, "Approve");
    expect((await f.json("/api/routines")).finishedLine.enabled).toBe(true);
    await ask(f, model, id, "change", { automaticHelp: true, runLimitMinutes: 240 });
    expect((await f.json("/api/settings")).quietDiscovery).toBe(false);
    expect(await f.json("/api/run-limit")).toEqual({ minutes: 120 });
  }, { ...flags, OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_PROACTIVE_MESSAGES: "1" }, isolated);
}, 40_000);

test("NAC-06 / NXW-05 provider handoff is a preview, native entry is an explicit choice, not a browser destination", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    await ask(f, model, id, "open", { section: "models", provider: "openai" });
    const page = await f.open(f.mac, 1200, { hash: `#/c/${id}` });
    await page.getByTestId("chat-open-settings").click({ timeout: 5_000 });
    const door = page.getByTestId("door-sign-in-openai");
    await door.waitFor({ timeout: 5_000 });
    expect(await door.evaluate(node => node === document.activeElement)).toBe(true);
    expect(f.opened).toEqual([]);
    await page.goto(`${f.origin}/#/settings/general`);
    await page.getByTestId("automatic-help-switch").waitFor();
    expect(await page.getByTestId("open-native-workspace").count()).toBe(0);
    await page.addInitScript(() => {
      Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, previewWorkspace() { document.body.dataset.opened = "yes"; } });
    });
    await page.reload();
    const open = page.getByTestId("open-native-workspace");
    await open.waitFor({ timeout: 5_000 });
    expect(await page.locator("body").getAttribute("data-opened")).toBeNull();
    await open.click();
    expect(await page.locator("body").getAttribute("data-opened")).toBe("yes");
  }, { ...flags, OPENOX_NATIVE_APPS: "1" });
}, 40_000);

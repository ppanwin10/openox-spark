import { expect, test } from "bun:test";
import { callTool, newChat, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

const flags = { OPENOX_CHAT_SETTINGS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1",
  OPENOX_PROACTIVE_AGENT: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_EVIDENCE_ONLY: "1" };
const isolated = { browser: false, name: "settings-actions" };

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

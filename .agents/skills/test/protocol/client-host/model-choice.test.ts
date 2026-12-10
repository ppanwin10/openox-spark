import { expect, test } from "bun:test";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { openai, responses } from "./fixtures/provider-fakes";

// Decision 0090, slice A (the Host's reasoning levels and catalog, MC-01–MC-05): isolated Hosts in one process with fake providers; no browser.
const pi = await import(Bun.resolveSync("@earendil-works/pi-ai", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/@earendil-works/pi-ai");
const { builtinModels } = await import(Bun.resolveSync("@earendil-works/pi-ai/providers/all", join(ROOT, "apps/linux"))) as { builtinModels(options: unknown): any };
const catalog = builtinModels({ credentials: { read: async () => undefined, list: async () => [], modify: async () => undefined, delete: async () => {} },
  authContext: { env: async () => undefined, fileExists: async () => false } });
const levelsOf = (provider: string, id: string) => pi.getSupportedThinkingLevels(catalog.getModel(provider, id)!);

// Models whose levels the tests rely on; the premise is checked first, so a pi-ai upgrade that changes one fails loudly here.
const can = { provider: "openai", modelId: "gpt-5.2" };      // off, low, medium, high, xhigh
const cannotBeOff = { provider: "openai", modelId: "gpt-5" }; // minimal, low, medium, high
const gaps = { provider: "baseten", modelId: "zai-org/GLM-5.3" }; // low, high, max
const plain = { provider: "openai", modelId: "gpt-4.1" };     // cannot reason
const single = { provider: "openai", modelId: "gpt-5-pro" };  // high only: no choice to make
const premise = () => {
  expect(levelsOf(can.provider, can.modelId)).toEqual(["off", "low", "medium", "high", "xhigh"]);
  expect(levelsOf(cannotBeOff.provider, cannotBeOff.modelId)).toEqual(["minimal", "low", "medium", "high"]);
  expect(levelsOf(gaps.provider, gaps.modelId)).toEqual(["low", "high", "max"]);
  expect(levelsOf(plain.provider, plain.modelId)).toEqual(["off"]);
  expect(levelsOf(single.provider, single.modelId)).toEqual(["high"]);
};
const keys = async (f: Fixture, ...providers: string[]) => { for (const id of providers) expect((await f.api(`/api/settings/providers/${id}/key`, "PUT", { key: "sk-fixture-key" })).status).toBe(200); };
const chat = async (f: Fixture, model: object) => (await f.json<{ id: number }>("/api/conversations", "POST", { model })).id;
const modelOf = async (f: Fixture, id: number) => (await f.json<any>(`/api/conversations/${id}`)).summary.model;
const defaultOf = async (f: Fixture) => (await f.json<any>("/api/settings")).defaultModel;
const say = async (f: Fixture, id: number) => {
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
  await f.until(() => f.json<any>(`/api/conversations/${id}`), view => !view.busy);
};
const on = { OPENOX_MODEL_CHOICE: "1" };

test("MC-01 gate off: no modelChoice flag or thinkingLevels, and a level is checked as today", async () => {
  premise();
  await fixture(async f => {
    await keys(f, "openai");
    const settings = await f.json<any>("/api/settings");
    expect(settings.modelChoice).toBeUndefined();
    const models = settings.providers.find((entry: any) => entry.id === "openai").models;
    expect(models.length).toBeGreaterThan(10);
    expect(models.some((model: any) => "thinkingLevels" in model)).toBe(false);
    // Today any level in the global list is taken for any model, one that cannot reason included; an unknown level is refused.
    expect((await f.api("/api/settings/default-model", "PUT", { ...plain, thinkingLevel: "high" })).status).toBe(200);
    expect(await defaultOf(f)).toMatchObject({ ...plain, thinkingLevel: "high" });
    expect((await f.api("/api/settings/default-model", "PUT", { ...plain, thinkingLevel: "ludicrous" })).status).toBe(400);
    // Changing a chat's model without naming a level drops its level, as today.
    const id = await chat(f, { ...can, thinkingLevel: "high" });
    expect(await modelOf(f, id)).toMatchObject({ thinkingLevel: "high" });
    expect((await f.api(`/api/conversations/${id}`, "PATCH", { model: cannotBeOff })).status).toBe(200);
    expect((await modelOf(f, id)).thinkingLevel).toBeUndefined();
  }, { OPENOX_MODEL_CHOICE: "0" }, { browser: false, name: "choice" });
}, 60_000);

test("MC-02 each model lists exactly the levels pi-ai gives, and only when there is a choice to make", async () => {
  premise();
  await fixture(async f => {
    const listed = (await f.json<any>("/api/settings")).providers;
    for (const provider of listed.filter((entry: any) => !entry.custom && !entry.adc)) await f.api(`/api/settings/providers/${provider.id}/key`, "PUT", { key: "sk-fixture-key" });
    const settings = await f.json<any>("/api/settings");
    expect(settings.modelChoice).toBe(true);
    let checked = 0, choices = 0;
    for (const provider of settings.providers.filter((entry: any) => entry.configured)) {
      for (const model of provider.models) {
        const expected = levelsOf(provider.id, model.id);
        if (expected.length > 1) { expect([provider.id, model.id, model.thinkingLevels]).toEqual([provider.id, model.id, expected]); choices++; }
        else expect([provider.id, model.id, model.thinkingLevels]).toEqual([provider.id, model.id, undefined]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1_000);
    expect(choices).toBeGreaterThan(900);
    const byId = (provider: string, id: string) => settings.providers.find((entry: any) => entry.id === provider).models.find((model: any) => model.id === id);
    expect(byId(can.provider, can.modelId).thinkingLevels).toEqual(["off", "low", "medium", "high", "xhigh"]);
    expect(byId(cannotBeOff.provider, cannotBeOff.modelId).thinkingLevels).toEqual(["minimal", "low", "medium", "high"]);
    expect(byId(plain.provider, plain.modelId).thinkingLevels).toBeUndefined();
    expect(byId(single.provider, single.modelId).thinkingLevels).toBeUndefined();
  }, on, { browser: false, name: "choice" });
}, 120_000);

test("MC-03 a supported level is kept, after a restart too; an unsupported one is refused with the plain message; Off keeps none", async () => {
  await fixture(async f => {
    await keys(f, "openai");
    expect((await f.api("/api/settings/default-model", "PUT", { ...can, thinkingLevel: "high" })).status).toBe(200);
    const id = await chat(f, { ...can, thinkingLevel: "xhigh" });
    expect(await defaultOf(f)).toMatchObject({ ...can, thinkingLevel: "high" });
    expect(await modelOf(f, id)).toMatchObject({ thinkingLevel: "xhigh" });
    await f.restart();
    expect(await defaultOf(f)).toMatchObject({ ...can, thinkingLevel: "high" });
    expect(await modelOf(f, id)).toMatchObject({ thinkingLevel: "xhigh" });
    // A level the model lacks, on the default, on a chat and on a new chat.
    for (const [path, method, body] of [["/api/settings/default-model", "PUT", { ...cannotBeOff, thinkingLevel: "xhigh" }], [`/api/conversations/${id}`, "PATCH", { model: { ...cannotBeOff, thinkingLevel: "max" } }],
      ["/api/conversations", "POST", { model: { ...plain, thinkingLevel: "low" } }]] as const) {
      const refused = await f.api(path, method, body);
      expect([path, refused.status]).toEqual([path, 400]);
      expect(await refused.json()).toMatchObject({ error: "That model doesn't have that reasoning level." });
    }
    expect(await defaultOf(f)).toMatchObject({ ...can, thinkingLevel: "high" });
    expect(await modelOf(f, id)).toMatchObject({ ...can, thinkingLevel: "xhigh" });
    // Off is always allowed, and keeps no level, even on a model that cannot be turned off.
    expect((await f.api("/api/settings/default-model", "PUT", { ...can, thinkingLevel: "off" })).status).toBe(200);
    expect((await defaultOf(f)).thinkingLevel).toBeUndefined();
    expect((await f.api(`/api/conversations/${id}`, "PATCH", { model: { ...cannotBeOff, thinkingLevel: "off" } })).status).toBe(200);
    expect(await modelOf(f, id)).toMatchObject({ ...cannotBeOff });
    expect((await modelOf(f, id)).thinkingLevel).toBeUndefined();
    expect((await f.api("/api/settings/default-model", "PUT", { ...plain, thinkingLevel: "off" })).status).toBe(200);
    expect((await f.api("/api/settings/default-model", "PUT", { ...can, thinkingLevel: "ludicrous" })).status).toBe(400);
  }, on, { browser: false, name: "choice" });
}, 90_000);

test("MC-04 a model change that names no level keeps the chosen level, or moves it to the closest the new model has; none stays none", async () => {
  await fixture(async f => {
    await keys(f, "openai", "baseten");
    const closest = (model: { provider: string; modelId: string }, level: string) => pi.clampThinkingLevel(catalog.getModel(model.provider, model.modelId)!, level as any);
    // Kept: the new model has it.
    const id = await chat(f, { ...gaps, thinkingLevel: "high" });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: can });
    expect(await modelOf(f, id)).toMatchObject({ ...can, thinkingLevel: "high" });
    // The nearest level is above (pi-ai's rule: up first), and the level is lost where only a level below exists, never an error.
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "medium" } });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: gaps });
    expect(closest(gaps, "medium")).toBe("high");
    expect(await modelOf(f, id)).toMatchObject({ ...gaps, thinkingLevel: "high" });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "xhigh" } });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: cannotBeOff });
    expect(closest(cannotBeOff, "xhigh")).toBe("high");
    expect(await modelOf(f, id)).toMatchObject({ ...cannotBeOff, thinkingLevel: "high" });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...cannotBeOff, thinkingLevel: "minimal" } });
    await f.json(`/api/conversations/${id}`, "PATCH", { model: can });
    expect(await modelOf(f, id)).toMatchObject({ ...can, thinkingLevel: closest(can, "minimal") });
    expect(closest(can, "minimal")).toBe("low");
    // A model that cannot reason keeps none.
    await f.json(`/api/conversations/${id}`, "PATCH", { model: plain });
    expect((await modelOf(f, id)).thinkingLevel).toBeUndefined();
    // A chat with no level keeps none on a model that cannot be turned off: it runs at the model's own default.
    const bare = await chat(f, can);
    await f.json(`/api/conversations/${bare}`, "PATCH", { model: cannotBeOff });
    expect(await modelOf(f, bare)).toMatchObject({ ...cannotBeOff });
    expect((await modelOf(f, bare)).thinkingLevel).toBeUndefined();
    // A request that names a level uses it.
    await f.json(`/api/conversations/${bare}`, "PATCH", { model: { ...can, thinkingLevel: "low" } });
    expect(await modelOf(f, bare)).toMatchObject({ ...can, thinkingLevel: "low" });
    // The default model moves the same way.
    await f.json("/api/settings/default-model", "PUT", { ...can, thinkingLevel: "xhigh" });
    await f.json("/api/settings/default-model", "PUT", cannotBeOff);
    expect(await defaultOf(f)).toMatchObject({ ...cannotBeOff, thinkingLevel: "high" });
  }, on, { browser: false, name: "choice" });
}, 90_000);

test("MC-05 the level reaches the request: a chat at High asks the provider for it, one at Off does not", async () => {
  await fixture(async f => {
    const bodies: any[] = [];
    f.on(openai.responses, hit => { bodies.push(JSON.parse(hit.body)); return responses("Hello"); });
    await keys(f, "openai");
    const id = await chat(f, { ...can, thinkingLevel: "high" });
    await say(f, id);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].reasoning?.effort).toBe("high");
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "off" } });
    await say(f, id);
    expect(bodies).toHaveLength(2);
    expect(bodies[1].reasoning?.effort).not.toBe("high");
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "low" } });
    await say(f, id);
    expect(bodies[2].reasoning?.effort).toBe("low");
  }, on, { browser: false, name: "choice" });
}, 90_000);

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import type { MessageActionsView } from "../../../../../packages/agent/src/adapters/linux/message-actions-contract";
import { discoverySettings } from "./fixtures/discovery-records";
import { lastUser, newChat, useModel, view } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { native } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const enabled = { ...discoverySettings, OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_SIDE_CHATS: "1", OPENOX_NATIVE_RERUNS: "1",
  OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_OFFLINE_COPY: "1",
  OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1" };
const path = (id: number) => `/api/conversations/${id}`;
const main = async (f: Fixture) => (await f.json<{ id: number }>("/api/conversations/main", "POST", {})).id;
const rows = async (f: Fixture) => (await f.json<{ items: { id: number; mainChat?: boolean }[] }>("/api/conversations")).items;
type Review = { id: number; scope: { device: string; connection: string; epoch: number }; revision: string };
type Choice = { review: Review; entry: number; source: string };
type Receipt = { requestId: string; choice: Choice; id: number; main: boolean; edited: boolean; submitted: boolean };
type Chat = {
  summary: { id: number; model: object; mainChat?: boolean };
  busy: boolean;
  error: string | null;
  blocks: { kind: { type: string; text?: string; entry?: number; source?: string; items?: { text?: string; source?: string }[] } }[];
  messageActions: MessageActionsView;
  nativeReruns?: { review: Review; entries: Record<string, number> };
};
const read = (f: Fixture, id: number) => f.json<Chat>(path(id) + "?side=1");
const words = (chat: Chat) => chat.blocks.map(block => block.kind.text ?? block.kind.items?.[0]?.text);
const settled = async (f: Fixture, id: number) => {
  const chat = await f.until(() => read(f, id), state => !state.busy && state.blocks.at(-1)?.kind.type === "agentContent");
  expect(chat).toMatchObject({ busy: false, error: null });
  return chat;
};
async function say(f: Fixture, id: number, text: string) {
  await f.json(path(id) + "/messages", "POST", { text });
  return settled(f, id);
}
function choice(chat: Chat, at: number) {
  const offer = chat.nativeReruns, kind = chat.blocks[at]!.kind;
  const source = kind.source ?? kind.items![0]!.source!;
  expect(offer).toBeDefined();
  expect(offer!.entries[source]).toBeNumber();
  return { review: offer!.review, source, entry: offer!.entries[source]! };
}
const replace = (f: Fixture, id: number, choice: Choice, key: string, text?: string) =>
  f.api(path(id) + "/reruns", "POST", { choice, text }, { "idempotency-key": key });

test("NXW-231: the web warning describes replacement; cancelling either review preserves the unsent draft", () => fixture(async f => {
  const model = await useModel(f), id = await main(f);
  await say(f, id, "Check the garden route.");
  await say(f, id, "Then plan lunch.");
  const page = await f.open(f.phone, 402, { touch: true });
  page.setDefaultTimeout(6_000);
  try {
    const input = page.getByTestId("composer-input"), cancel = page.getByTestId("dialog-cancel");
    await page.getByText("Answer 2", { exact: true }).first().waitFor();
    await input.fill("Keep this draft");
    const open = async (mine: boolean) => {
      const turn = page.getByTestId(mine ? "user-message" : "agent-message").first();
      const more = turn.getByTestId("message-more");
      if (!await more.isVisible()) await turn.getByText(mine ? "Check the garden route." : "Answer 1", { exact: true }).tap();
      await more.tap();
      await page.getByTestId(mine ? "edit-message" : "regenerate-reply").click();
    };
    await open(false);
    await cancel.waitFor();
    await shot(page, "web-regenerate");
    expect(await page.getByTestId("dialog").innerText()).toContain("Later messages");
    await cancel.click();
    await open(true);
    expect(await input.inputValue()).toBe("Check the garden route.");
    await shot(page, "web-edit");
    await page.getByTestId("editing-chip").tap();
    expect(await input.inputValue()).toBe("Keep this draft");
    await open(true);
    await input.fill("Walk by the water.");
    await page.getByTestId("send").tap();
    await cancel.waitFor();
    await shot(page, "web-edit-review");
    await cancel.click();
    expect(await input.inputValue()).toBe("Walk by the water.");
    expect(model.requests).toHaveLength(2);
    await page.getByTestId("send").tap();
    await page.getByTestId("dialog-confirm").click();
    await page.getByText("Answer 3", { exact: true }).first().waitFor();
    expect(await input.inputValue()).toBe("Keep this draft");
    expect(await page.getByTestId("user-message").count()).toBe(1);
    expect(lastUser(model.requests[2]!)).toBe("Walk by the water.");
    expect((await f.api(path(id))).status).toBe(404);
    expect(await rows(f)).toHaveLength(1);
    await shot(page, "web-replaced");
  } finally { await page.context().close(); }
}, enabled, { name: "rerun-web" }), 60_000);

test("NXW-232/234: regeneration transfers Main; editing a Side preserves only its earlier history", () => fixture(async f => {
  const model = await useModel(f);
  for (const isMain of [true, false]) {
    const id = isMain ? await main(f) : await newChat(f);
    await say(f, id, "First route");
    await say(f, id, "Second route");
    const original = await say(f, id, "Do not carry this turn");
    const selected = choice(original, isMain ? 3 : 2), edited = isMain ? undefined : "Updated route · 海边";
    const key = crypto.randomUUID(), before = model.requests.length;
    const response = await replace(f, id, selected, key, edited);
    expect(response.status).toBe(202);
    const receipt = await response.json() as Receipt;
    expect(receipt).toEqual({ requestId: key, choice: selected, id: expect.any(Number), main: isMain, edited: !isMain, submitted: true });
    expect(receipt.id).not.toBe(id);
    const next = await settled(f, receipt.id);
    expect(words(next)).toEqual([...words(original).slice(0, 2), edited ?? "Second route", `Answer ${before + 1}`]);
    expect(next.summary.model).toEqual(original.summary.model);
    expect(!!next.summary.mainChat).toBe(isMain);
    expect((await f.json("/api/conversations/main")).id === receipt.id).toBe(isMain);
    expect((await f.api(path(id))).status).toBe(404);
    expect(lastUser(model.requests[before]!)).toBe(edited ?? "Second route");
    expect(JSON.stringify(model.requests[before]!.messages)).not.toContain("Do not carry this turn");
    const proof = `${path(id)}/reruns/${key}`;
    expect(await f.json(proof)).toEqual(receipt);
    expect((await native(f.origin + proof, { headers: { origin: f.origin, cookie: f.phone } })).status).toBe(404);
    expect(await f.json(`${path(receipt.id)}/submissions/${key}`)).toMatchObject({ status: "done", replayed: true, inputApplied: false });
    expect((await replace(f, id, selected, key, edited)).status).toBe(200);
    expect((await replace(f, id, selected, key, "Changed again")).status).toBe(409);
    expect(model.requests).toHaveLength(before + 1);
    expect(await rows(f)).toHaveLength(isMain ? 1 : 2);
    await f.restart();
    expect((await f.api(proof)).status).toBe(404);
  }
}, enabled, { name: "rerun-main-side", browser: false }), 60_000);

test("NXW-233: reject an old, blocked or misdirected selection before any replacement", () => fixture(async f => {
  const model = await useModel(f), id = await main(f);
  const original = await say(f, id, "First route");
  const first = choice(original, 0), reply = choice(original, 1);
  expect((await view(f, id)).nativeReruns).toBeUndefined();
  expect((await replace(f, id, reply, crypto.randomUUID(), "Not my words")).status).toBe(409);
  expect((await replace(f, id, first, crypto.randomUUID())).status).toBe(409);
  for (const text of ["   ", "a".repeat(100_001)]) expect((await replace(f, id, first, crypto.randomUUID(), text)).status).toBe(400);
  const scope = reply.review.scope;
  for (const changed of [{ ...scope, device: "other" }, { ...scope, epoch: scope.epoch + 1 }, { ...scope, connection: crypto.randomUUID() }]) {
    expect((await replace(f, id, { ...reply, review: { ...reply.review, scope: changed } }, crypto.randomUUID())).status).toBe(409);
  }
  const other = await newChat(f);
  expect((await replace(f, other, reply, crypto.randomUUID())).status).toBe(409);
  const file = `conversations/${other}/note.txt`;
  await f.host.profile.writeFile(file, "First");
  await f.json(path(other) + "/messages", "POST", { text: "Use this file", attachments: [file] });
  expect((await settled(f, other)).nativeReruns).toBeUndefined();
  const current = await say(f, id, "Another device");
  expect((await replace(f, id, reply, crypto.randomUUID())).status).toBe(409);
  const fresh = choice(current, 1);
  model.hold();
  try {
    await f.json(path(id) + "/messages", "POST", { text: "Keep working" });
    expect(await f.until(async () => model.active, n => n === 1)).toBe(1);
    expect((await read(f, id)).nativeReruns).toBeUndefined();
    expect((await replace(f, id, fresh, crypto.randomUUID())).status).toBe(409);
    expect(model.active).toBe(1);
  } finally { model.release(); }
  await settled(f, id);
  expect((await f.json("/api/conversations/main")).id).toBe(id);
  expect(await rows(f)).toHaveLength(2);
  expect(model.requests).toHaveLength(4);
}, enabled, { name: "rerun-refusal", browser: false }), 60_000);

test("NXW-234: replacing the chat is not proof the new input was admitted", () => fixture(async f => {
  const model = await useModel(f), id = await main(f), key = crypto.randomUUID();
  const selected = choice(await say(f, id, "Keep this request"), 1);
  const submit = f.host.submit.bind(f.host);
  f.host.submit = () => Promise.reject(new Error("Interrupted before admission"));
  try { expect((await replace(f, id, selected, key)).status).toBe(503); }
  finally { f.host.submit = submit; }
  const receipt = await f.json<Receipt>(`${path(id)}/reruns/${key}`);
  expect(receipt).toMatchObject({ requestId: key, choice: selected, main: true, submitted: false });
  expect((await f.json("/api/conversations/main")).id).toBe(receipt.id);
  expect((await f.api(`${path(receipt.id)}/submissions/${key}`)).status).toBe(404);
  expect((await replace(f, id, selected, key)).status).toBe(200);
  expect(model.requests).toHaveLength(1);
}, enabled, { name: "rerun-lost", browser: false }), 40_000);

test("NXW-235: a hidden web draft blocks a replacement and only the matching hold returns to the new Main", () => fixture(async f => {
  const model = await useModel(f), id = await main(f);
  const selected = choice(await say(f, id, "First route"), 1);
  const page = await f.open(f.phone, 1280, { language: "zh", dark: true });
  page.setDefaultTimeout(7_000);
  try {
    await page.addInitScript(() => Reflect.set(window, "openoxNative", { platform: "ios", previewWorkspace() {} }));
    await page.reload();
    const input = page.getByTestId("composer-input"), request = crypto.randomUUID();
    await page.getByText("Answer 1", { exact: true }).first().waitFor();
    const device = await page.evaluate(async () => (await (await fetch("/api/session")).json()).device.id);
    const scope = { chat: id, device, profile: f.host.profile.id, epoch: f.host.contentEpoch, request };
    const hold = () => page.evaluate(value => Reflect.get(window, "openoxSideChatReady")(value), scope);
    await input.fill("Unsent");
    expect(await hold()).toBeFalse();
    await input.fill("");
    expect(await hold()).toBeTrue();
    const result = await replace(f, id, selected, crypto.randomUUID());
    expect(result.status).toBe(202);
    const receipt = await result.json() as Receipt;
    const release = (key: string) => page.evaluate(({ key, replacement }) =>
      Reflect.get(window, "openoxFinishSideChat")(key, true, replacement), { key, replacement: receipt.id });
    expect(await release(crypto.randomUUID())).toBeFalse();
    expect(await release(request)).toBeTrue();
    await page.getByText("Answer 2", { exact: true }).first().waitFor();
    expect(await page.getByTestId("toast-error").count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.inert)).toBeFalse();
    expect(model.requests).toHaveLength(2);
    await shot(page, "web-handoff");
  } finally { await page.context().close(); }
}, enabled, { name: "rerun-held" }), 60_000);

test("NXW-233: the original browser mutation cannot handle a checked replacement when disabled", () => fixture(async f => {
  const model = await useModel(f), id = await newChat(f), chat = await say(f, id, "No replacement");
  expect(chat.nativeReruns).toBeUndefined();
  expect((await f.api(path(id) + "/reruns", "POST", { entry: chat.blocks[0]!.kind.entry })).status).toBe(404);
  expect(model.requests).toHaveLength(1);
}, { ...enabled, OPENOX_NATIVE_RERUNS: "0" }, { name: "rerun-off", browser: false }), 30_000);

test.if(process.platform === "darwin")("NXW-236: paired Mac and phone edit and regenerate once, even with interrupted acknowledgements", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-rerun-"));
  try {
    const app = await workspaceCaller(work, "workspace-side-chats");
    await fixture(async f => {
      const model = await useModel(f), id = await main(f), other = await newChat(f);
      await say(f, id, "Riverside");
      await say(f, id, "Later Main");
      await say(f, other, "Museum");
      const seen: string[] = [];
      const original = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(req: Request, mutation: boolean, run: () => Promise<T>) => {
        const response = await original(req, mutation, run);
        if (new URL(req.url).pathname.includes("/reruns")) {
          seen.push(req.method);
          if (mutation) throw new HTTPError(503, "Interrupted after admission");
        }
        return response;
      };
      const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.profile.id, id, other, rerun: true };
      const caller = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
      const output = await new Response(caller.stdout).text();
      expect(await caller.exited).toBe(0);
      expect(output.trim()).toBe("Replacements verified");
      expect(seen).toEqual(["POST", "GET", "POST", "GET"]);
      const list = await rows(f);
      expect(list).toHaveLength(2);
      expect(words(await settled(f, list.find(row => row.mainChat)!.id))).toEqual(["Riverside", "Answer 4"]);
      expect(words(await settled(f, list.find(row => !row.mainChat)!.id))).toEqual(["Museum on Sunday", "Answer 5"]);
      expect(model.requests.slice(3).map(lastUser)).toEqual(["Riverside", "Museum on Sunday"]);
    }, enabled, { name: "rerun-paired", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

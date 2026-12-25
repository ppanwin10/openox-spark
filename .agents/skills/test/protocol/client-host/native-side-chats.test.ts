import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HTTPError } from "../../../../../apps/linux/src/http";
import type { MessageActionsView } from "../../../../../packages/agent/src/adapters/linux/message-actions-contract";
import { callTool, newChat, useModel, view } from "./fixtures/held-model";
import { discoverySettings } from "./fixtures/discovery-records";
import { fixture, noSideScroll, shot, type Fixture } from "./fixtures/model-browser";
import { completions, native } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const enabled = { ...discoverySettings, OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_SIDE_CHATS: "1", OPENOX_CLEAR_STATUS: "1",
  OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_PROACTIVE_AGENT: "1" };
const path = (id: number) => `/api/conversations/${id}`;
const actions = (id: number) => path(id) + "/side";
type Review = { scope: { device: string; connection: string; epoch: number }; revision: string };
type Row = { id: number; title: string; favorite: boolean; archived?: boolean; sideActions?: Review };
const list = async (f: Fixture) => (await f.json<{ items: Row[] }>("/api/conversations?native=1")).items;
const latest = async (f: Fixture, id: number) => {
  const row = (await list(f)).find(item => item.id === id);
  if (!row?.sideActions) throw Error("The visible Side chat has no checked actions");
  return row.sideActions;
};
const change = (f: Fixture, id: number, review: Review, edit: object) => f.api(actions(id), "PATCH", { review, ...edit });
const remove = (f: Fixture, id: number, review: Review) => f.api(actions(id), "DELETE", { review, confirm: true });
async function ask(f: Fixture, text: string, id?: number) {
  const chat = id ?? await newChat(f);
  await f.json(`${path(chat)}/messages`, "POST", { text });
  expect(await f.until(() => view(f, chat), item => !item.busy || item.pendingPrompt)).toMatchObject({ busy: false, error: null });
  return chat;
}

const branches = { ...enabled, OPENOX_NATIVE_BRANCHES: "1" };
const branchPath = (id: number) => `${path(id)}/branches`;
type BranchView = {
  nativeBranches?: { review: Review & { id: number }; entries: Record<string, number> };
  messageActions: MessageActionsView;
  blocks: { kind: { type: string; entry?: number; text?: string; files?: string[]; items?: { text?: string }[] } }[];
};
const detail = (f: Fixture, id: number) => f.json<BranchView>(`${path(id)}?side=1`);
function firstBranch(chat: BranchView) {
  const offer = chat.nativeBranches;
  expect(offer).toBeDefined();
  const source = Object.values(chat.messageActions.targets).find(target => target.role === "assistant")!.ref.source;
  const entry = chat.blocks.find(block => block.kind.type === "userText")!.kind.entry!;
  expect(offer!.entries[source]).toBe(entry);
  return { review: offer!.review, source, entry };
}
const fork = (f: Fixture, id: number, branch: object, key: string = crypto.randomUUID()) =>
  f.api(branchPath(id), "POST", branch, { "idempotency-key": key });

test("NXW-224: Branch in the full workspace opens the selected prefix and leaves the original draft", () => fixture(async f => {
  const model = await useModel(f);
  const { id } = await f.json<{ id: number }>("/api/conversations/main", "POST", {});
  await ask(f, "Check the garden route.", id);
  await ask(f, "Then plan lunch.", id);
  for (const width of [402, 1280]) {
    const phone = width === 402;
    const page = await f.open(phone ? f.phone : f.mac, width, { touch: phone, dark: !phone, language: phone ? "en" : "zh" });
    try {
      const input = page.getByTestId("composer-input"), first = page.getByText("Answer 1", { exact: true }).first();
      const later = page.getByText("Answer 2", { exact: true }).first();
      await later.waitFor();
      await input.fill("Keep this draft");
      const open = async (capture = false) => {
        const more = page.getByTestId("agent-message").filter({ hasText: "Answer 1" }).getByTestId("message-more");
        if (phone) {
          if (!await more.isVisible()) await first.tap();
        } else await first.hover();
        if (phone) await more.tap(); else await more.click();
        const branch = page.getByTestId("branch-reply");
        await branch.waitFor({ timeout: 5_000 });
        if (capture) await shot(page, `branch-menu-${width}`);
        await branch.click();
        await page.getByTestId("dialog-confirm").waitFor();
      };
      const before = await list(f);
      await open(true);
      await shot(page, `branch-confirm-${width}`);
      await page.getByTestId("dialog-cancel").click();
      expect(await input.inputValue()).toBe("Keep this draft");
      expect(await list(f)).toHaveLength(before.length);
      await open();
      await page.getByTestId("dialog-confirm").click();
      await page.waitForURL(/#\/c\/\d+$/);
      await later.waitFor({ state: "hidden" });
      await first.waitFor();
      expect(await input.inputValue()).toBe("");
      expect(await list(f)).toHaveLength(before.length + 1);
      await shot(page, `branch-side-${width}`);
      await page.goto(`${f.origin}/#/main`);
      await later.waitFor();
      expect(await input.inputValue()).toBe("Keep this draft");
      await shot(page, `branch-return-${width}`);
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(2);
}, branches, { name: "branch-web" }), 90_000);

test("NXW-225/227: a checked branch copies only the chosen turn, never its receipts, and has an owner-only result", () => fixture(async f => {
  const model = await useModel(f);
  const { id } = await f.json<{ id: number }>("/api/conversations/main", "POST", {});
  const file = `conversations/${id}/Notes.txt`;
  expect((await f.api(`/api/files/content?path=${encodeURIComponent(file)}`, "PUT", "Lunch at noon")).ok).toBeTrue();
  await f.json(`${path(id)}/messages`, "POST", { text: "First route", attachments: [file] });
  expect(await f.until(() => view(f, id), value => !value.busy)).toMatchObject({ busy: false, error: null });
  await ask(f, "Later turn", id);
  await f.json("/api/services/en.wikipedia.org/attach", "POST", { conversation: id });
  const initial = await detail(f, id), original = firstBranch(initial), reaction = crypto.randomUUID();
  const ref = initial.messageActions.targets[original.source]!.ref;
  await f.json(`${path(id)}/reactions`, "POST", { ref, emoji: "👍", expectedRevision: initial.messageActions.revision, requestId: reaction });
  expect((await fork(f, id, original)).status).toBe(409);
  const branch = firstBranch(await detail(f, id)), key = crypto.randomUUID();
  const result = await fork(f, id, branch, key);
  expect(result.status).toBe(201);
  const created = await result.json() as { id: number; requestId: string; branch: typeof branch };
  expect(created).toEqual({ id: expect.any(Number), requestId: key, branch });
  expect(created.id).not.toBe(id);
  const receipt = `${branchPath(id)}/${key}`;
  expect(await f.json(receipt)).toEqual(created);
  expect((await native(f.origin + receipt, { headers: { origin: f.origin, cookie: f.phone } })).status).toBe(404);
  expect((await fork(f, id, branch, key)).status).toBe(200);
  expect((await fork(f, id, branch)).status).toBe(409);
  expect((await fork(f, id, { ...branch, entry: branch.entry + 1 }, key)).status).toBe(409);
  const copy = await detail(f, created.id), kept = await detail(f, id);
  expect(copy.blocks.map(item => item.kind)).toMatchObject([{ text: "First route", files: [file] }, { items: [{ text: "Answer 1" }] }]);
  expect(kept.blocks.filter(item => item.kind.type === "userText").map(item => item.kind.text)).toEqual(["First route", "Later turn"]);
  expect(kept.messageActions.targets[branch.source]?.emoji).toBe("👍");
  expect(Object.values(copy.messageActions.targets).every(target => target.emoji === null && target.ref.conversationId === created.id)).toBeTrue();
  expect((await f.api(`${path(created.id)}/reactions/${reaction}`)).status).toBe(404);
  expect((await view(f, created.id)).summary.model).toEqual((await view(f, id)).summary.model);
  expect((await f.json(`/api/services?conversation=${created.id}`)).services).toContainEqual(expect.objectContaining({ domain: "en.wikipedia.org", attached: true }));
  expect(await list(f)).toHaveLength(2);
  const side = firstBranch(copy);
  expect((await fork(f, created.id, side)).status).toBe(201);
  expect((await f.json("/api/conversations/main")).id).toBe(id);
  const older = firstBranch(await detail(f, id));
  await f.restart();
  expect((await f.api(receipt)).status).toBe(404);
  expect((await fork(f, id, older)).status).toBe(409);
  expect(await list(f)).toHaveLength(3);
  expect(model.requests).toHaveLength(2);
}, branches, { name: "branch-results", browser: false }), 60_000);

test("NXW-227a: an interruption after the fork but before its receipt is uncertain, not invalid input", () => fixture(async f => {
  const model = await useModel(f), id = await ask(f, "Original"), key = crypto.randomUUID();
  const branch = firstBranch(await detail(f, id)), original = f.host.profile.branch.bind(f.host.profile);
  f.host.profile.branch = async (...args) => {
    await original(...args);
    throw new Error("Interrupted after fork");
  };
  try { expect((await fork(f, id, branch, key)).status).toBe(503); }
  finally { f.host.profile.branch = original; }
  expect((await f.api(`${branchPath(id)}/${key}`)).status).toBe(404);
  expect((await fork(f, id, branch, key)).status).toBe(409);
  expect(await list(f)).toHaveLength(2);
  expect(model.requests).toHaveLength(1);
}, branches, { name: "branch-unknown", browser: false }), 30_000);

test("NXW-226: refuse stale, wrong-part and occupied chat branches without sending or forking", () => fixture(async f => {
  const model = await useModel(f), id = await ask(f, "First"), other = await ask(f, "First");
  await ask(f, "Second", id);
  const chat = await detail(f, id), branch = firstBranch(chat);
  const { scope } = branch.review, sender = Object.values(chat.messageActions.targets).find(target => target.role === "user")!;
  expect((await view(f, id)).nativeBranches).toBeUndefined();
  expect((await fork(f, other, branch)).status).toBe(409);
  for (const changed of [{ ...scope, device: "other" }, { ...scope, connection: crypto.randomUUID() }, { ...scope, epoch: scope.epoch + 1 }]) {
    expect((await fork(f, id, { ...branch, review: { ...branch.review, scope: changed } })).status).toBe(409);
  }
  expect((await fork(f, id, { ...branch, text: "Never rerun" })).status).toBe(400);
  expect((await fork(f, id, { ...branch, source: sender.ref.source })).status).toBe(409);
  const later = chat.blocks.filter(item => item.kind.type === "userText").at(-1)!.kind.entry;
  expect((await fork(f, id, { ...branch, entry: later })).status).toBe(409);
  await f.host.withChatWrite(id, true, async () => {
    expect((await fork(f, id, branch)).status).toBe(409);
    return new Response();
  });
  expect((await fork(f, id, branch)).status).toBe(409);
  const beforeRename = firstBranch(await detail(f, id));
  await f.json(path(id), "PATCH", { title: "Changed on another device" });
  expect((await fork(f, id, beforeRename)).status).toBe(409);
  const beforeWork = firstBranch(await detail(f, id));
  model.hold();
  try {
    await f.json(`${path(id)}/messages`, "POST", { text: "Still working" });
    expect(await f.until(async () => model.active, n => n === 1)).toBe(1);
    expect((await detail(f, id)).nativeBranches).toBeUndefined();
    expect((await fork(f, id, beforeWork)).status).toBe(409);
    expect(model.active).toBe(1);
    await f.json(`${path(id)}/messages`, "POST", { queue: crypto.randomUUID(), text: "Later" });
    await f.json(`${path(id)}/stop`, "POST", {});
    expect(await f.until(() => view(f, id), v => !v.busy && v.queued[0]?.held)).toMatchObject({ busy: false, queued: [{ held: true }] });
    expect((await detail(f, id)).nativeBranches).toBeUndefined();
    expect((await fork(f, id, beforeWork)).status).toBe(409);
  } finally { model.release(); }
  expect(await list(f)).toHaveLength(2);
  expect(model.requests).toHaveLength(4);
}, branches, { name: "branch-refused", browser: false }), 60_000);

test("NXW-226: no branch offer or checked write on a Side-only Host", () => fixture(async f => {
  const model = await useModel(f), id = await ask(f, "First");
  const chat = await detail(f, id);
  expect(chat.nativeBranches).toBeUndefined();
  expect((await fork(f, id, { entry: chat.blocks[0]?.kind.entry })).status).toBe(404);
  expect(await list(f)).toHaveLength(1);
  expect(model.requests).toHaveLength(1);
}, { ...enabled, OPENOX_NATIVE_BRANCHES: "0" }, { name: "branch-legacy", browser: false }), 30_000);

test("NXW-123/124: checked Side edits keep the original displayed title, scope and active owner", () => fixture(async f => {
  const model = await useModel(f), first = await ask(f, "Museum"), second = await ask(f, "Museum");
  const { id: main } = await f.json("/api/conversations/main", "POST", {});
  await ask(f, "Main conversation", main);
  const temporary = await f.json("/api/conversations", "POST", { temporary: true });
  const { generation } = await f.json("/api/ideas/generate", "POST", { expectedRevision: 1 }, { "idempotency-key": crypto.randomUUID() });
  expect((await f.until(() => view(f, generation.conversationId), v => !v.busy)).busy).toBeFalse();
  const before = model.requests.length;
  expect((await f.json("/api/conversations")).items.every((item: Row) => !item.sideActions)).toBeTrue();
  expect((await list(f)).filter(item => item.sideActions).map(item => item.id).sort()).toEqual([first, second].sort());
  const review = await latest(f, first);
  expect((await f.json(`${path(first)}?native=1`)).summary.sideActions).toEqual(review);
  for (const id of [second, main, temporary.id, generation.conversationId]) expect((await remove(f, id, review)).status).toBe(409);
  for (const scope of [{ ...review.scope, device: "other" }, { ...review.scope, epoch: review.scope.epoch + 1 },
    { ...review.scope, connection: crypto.randomUUID() }]) expect((await change(f, first, { ...review, scope }, { favorite: true })).status).toBe(409);
  const peer = await native(f.origin + actions(first), { method: "PATCH", headers: { origin: f.origin, cookie: f.phone, "content-type": "application/json" },
    body: JSON.stringify({ review, favorite: true }) });
  expect(peer.status).toBe(409);
  for (const edit of [{ title: " " }, { title: "😀".repeat(101) }, { title: "A", favorite: true }, { archived: false }, { recall: true }, { model: {} }])
    expect((await change(f, first, review, edit)).status).toBe(400);
  expect((await f.api(actions(first), "DELETE", { review })).status).toBe(400);
  expect((await change(f, first, review, { title: "Cafe\u0301 · 周四" })).status).toBe(200);
  expect((await remove(f, first, review)).status).toBe(409);
  const rename = await latest(f, first);
  expect((await change(f, first, rename, { favorite: true })).status).toBe(200);
  expect((await list(f))[0]).toMatchObject({ id: first, favorite: true, title: "Cafe\u0301 · 周四" });
  await f.restart();
  expect((await list(f))[0]).toMatchObject({ id: first, favorite: true, title: "Cafe\u0301 · 周四" });
  const pinned = await latest(f, first);
  await f.json(path(first), "PATCH", { title: "Changed elsewhere" });
  expect((await change(f, first, pinned, { favorite: false })).status).toBe(409);
  expect((await change(f, first, await latest(f, first), { favorite: false })).status).toBe(200);
  expect((await view(f, first)).summary).toMatchObject({ favorite: false, title: "Changed elsewhere" });
  expect((await view(f, second)).summary.title).toBe("Museum");
  expect(model.requests).toHaveLength(before);
}, enabled, { name: "side-identity", browser: false }), 60_000);

test("NXW-123: an older Host never treats a checked request as an ordinary mutation", () => fixture(async f => {
  await useModel(f);
  const id = await ask(f, "Keep this chat");
  expect((await list(f))[0]?.sideActions).toBeUndefined();
  expect((await f.api(actions(id), "PATCH", { title: "Changed" })).status).toBe(404);
  expect((await f.api(actions(id), "DELETE", { confirm: true })).status).toBe(404);
  expect((await view(f, id)).summary.title).toBe("Keep this chat");
}, { ...enabled, OPENOX_NATIVE_SIDE_CHATS: "0" }, { name: "side-legacy", browser: false }), 30_000);

const dataOptions = { ...enabled, OPENOX_UI_POLISH: "1", OPENOX_DATA_SETTINGS: "1" };
const overview = "/api/data-controls?review=1";
const archives = "/api/conversations/archived";
const archived = (id: number) => path(id) + "/archived";
type Archive = { id: number; title: string; createdAt: number; lastActivity: number | null; review: Review & { id: number } };
const rows = async (f: Fixture) => (await f.json<{ items: Archive[] }>(archives)).items;
const restore = (f: Fixture, row: Archive) => f.api(archived(row.id), "PATCH", { review: row.review, archived: false });

function listedChat(f: Fixture, title = "Walking route") {
  return f.host.profile.adopt({ title, files: [], messages: () => [
    { model: [{ role: "user", content: "Save the route for Saturday", timestamp: Date.now() }] },
  ] });
}

test("NXW-531/543 only the selected paired workspace offers a reviewed Data controls page", () => fixture(async f => {
  const before = await f.json("/api/data-controls");
  const response = await f.api(overview);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const checked = await response.json();
  expect(checked.caller).toMatchObject({ connection: f.host.profile.id, epoch: f.host.contentEpoch, device: expect.any(String) });
  expect(checked).toEqual({ ...before, caller: checked.caller });
  expect(checked.collector).toEqual({ available: false, sending: false });
  expect(await f.json(archives)).toEqual({ scope: checked.caller, items: [] });
  expect((await f.api(overview + "&reset=1")).status).toBe(400);
  expect((await f.api(overview, "POST", {})).status).toBe(405);
  for (const url of [archives, overview]) expect((await f.api(url, "GET", undefined, { origin: "https://another.example.invalid" })).ok).toBeFalse();
  process.env.OPENOX_DATA_SETTINGS = "0";
  expect((await f.json("/api/settings")).features.dataSettings).toBeUndefined();
  expect((await f.api(overview)).status).toBe(404);
  expect((await f.api(archives)).status).toBe(404);
  expect(await f.json("/api/data-controls")).toEqual(before);
}, dataOptions, { name: "data-scope", browser: false }), 30_000);

test("NXW-532–534 archived metadata follows pagination and only the original checked chat can return", () => fixture(async f => {
  const model = await useModel(f);
  const first = await ask(f, "Only the original message, not the title");
  const before = (await view(f, first)).blocks;
  const side = await latest(f, first);
  await f.json(path(first), "PATCH", { title: "Garden", archived: true });
  const original = (await rows(f))[0]!;
  expect(original).toMatchObject({ id: first, title: "Garden", review: { id: first } });
  expect(Object.keys(original).sort()).toEqual(["createdAt", "id", "lastActivity", "review", "title"]);
  expect(JSON.stringify(original)).not.toContain("Only the original message");
  await f.json("/api/conversations/main", "POST", {});
  await f.json("/api/conversations", "POST", { temporary: true });
  for (let i = 0; i < 100; i++) await listedChat(f);
  const second = await ask(f, "One more message");
  await f.json(path(second), "PATCH", { title: "Garden", archived: true });
  const requests = model.requests.length;
  const top = await f.host.profile.list(100);
  expect(top.next).toBeDefined();
  expect(top.items.some(row => row.id === first)).toBeFalse();
  const all = await rows(f);
  expect(all.map(item => item.id)).toEqual([second, first]);
  expect(all[0]!.title).toBe(all[1]!.title);
  expect((await f.api(archived(first), "PATCH", { review: side, archived: false })).status).toBe(409);
  expect((await f.api(archived(second), "DELETE", { review: original.review, confirm: true })).status).toBe(409);
  expect((await remove(f, first, original.review)).status).toBe(409);
  expect((await change(f, first, original.review, { favorite: true })).status).toBe(409);
  for (const change of [{ archived: true }, { title: "Wrong" }, { archived: false, favorite: true }]) {
    expect((await f.api(archived(first), "PATCH", { review: original.review, ...change })).status).toBe(400);
  }
  expect((await f.api(archived(first), "DELETE", { review: original.review })).status).toBe(400);
  for (const mismatch of [{ device: "other" }, { connection: crypto.randomUUID() }, { epoch: original.review.scope.epoch + 1 }]) {
    const review = { ...original.review, scope: { ...original.review.scope, ...mismatch } };
    expect((await f.api(archived(first), "PATCH", { review, archived: false })).status).toBe(409);
  }
  await f.json(path(first), "PATCH", { title: "Updated on another device" });
  expect((await restore(f, original)).status).toBe(409);
  const fresh = (await rows(f)).find(row => row.id === first)!;
  const changed = await Promise.all([restore(f, fresh), restore(f, fresh)]);
  expect(changed.map(result => result.status).sort()).toEqual([200, 409]);
  expect(await f.json(archived(first))).toEqual({ id: first, archived: false, scope: fresh.review.scope });
  await f.json(path(first), "PATCH", { archived: true });
  expect((await restore(f, fresh)).status).toBe(409);
  const current = (await rows(f)).find(row => row.id === first)!;
  expect((await restore(f, current)).status).toBe(200);
  await f.restart();
  expect((await rows(f)).map(item => item.id)).toEqual([second]);
  expect((await view(f, first)).blocks).toEqual(before);
  expect((await list(f)).find(item => item.id === first)?.sideActions).toBeDefined();
  expect(model.requests).toHaveLength(requests);
}, dataOptions, { name: "reviewed-archive", browser: false }), 75_000);

test.if(process.platform === "darwin")("NXW-535 paired Data controls verifies a lost restore by reading, never replaying", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-agent-"));
  try {
    const executable = await workspaceCaller(work, "workspace-identity");
    for (const on of [true, false]) await fixture(async f => {
      const model = await useModel(f), id = await listedChat(f, "Terrace");
      await f.json(path(id), "PATCH", { archived: true });
      expect((await list(f)).find(row => row.id === id)).toMatchObject({ title: "Terrace", archived: true });
      const content = f.host.withContentRequest.bind(f.host);
      let changes = 0, checks = 0;
      f.host.withContentRequest = async (req, mutation, run) => {
        const answer = await content(req, mutation, run);
        if (new URL(req.url).pathname === archived(id)) {
          if (req.method === "GET") checks++;
          else {
            changes++;
            throw new HTTPError(503, "Interrupted after saving");
          }
        }
        return answer;
      };
      const input = { origin: f.origin, cookie: f.phone, peer: f.mac, connection: f.host.profile.id, work, action: on ? "data" : "data-off" };
      const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 35_000 });
      const text = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(text.trim()).toBe(input.action);
      expect([changes, checks]).toEqual(on ? [1, 1] : [0, 0]);
      expect((await view(f, id)).summary.archived === true).toBe(!on);
      expect(model.requests).toEqual([]);
    }, { ...dataOptions, OPENOX_DATA_SETTINGS: on ? "1" : "0" }, { browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 100_000);

for (const touch of [false, true]) test(`NXW-536/537/539 Data controls links review without acting on ${touch ? "touch" : "desktop"}`, () =>
  fixture(async f => {
    const model = await useModel(f);
    const page = await f.open(touch ? f.phone : f.mac, touch ? 375 : 1280, { language: touch ? "zh" : "en", dark: touch, touch });
    const id = (key: string) => page.getByTestId(key), writes: string[] = [];
    const go = (review: string) => page.evaluate(value => { location.hash = "#/settings/data?review=" + value; }, review);
    const back = page.locator('[data-testid="settings-back"]:visible');
    try {
      page.setDefaultTimeout(5500);
      await id("composer-input").fill("Keep the garden draft");
      page.on("request", r => {
        if (r.method() !== "GET" && r.url().includes("/api/data-controls")) writes.push(r.method() + " " + new URL(r.url()).pathname);
      });
      await go("export");
      await id("data-export-download").waitFor();
      expect(new URL(page.url()).hash).toBe("#/settings/data");
      await back.click();
      await id("data-training-card").waitFor();
      expect(await id("muse-data-training").isDisabled()).toBeTrue();
      expect(await id("muse-data-training").isChecked()).toBeFalse();
      expect(await id("muse-data-learn-more").evaluate(n => Math.min(n.clientHeight, n.clientWidth))).toBeGreaterThanOrEqual(44);
      await shot(page, `data-root-${touch}`);
      expect(await noSideScroll(page)).toBeTrue();
      const actionsCard = await id("data-actions-card").boundingBox(), copyCard = await id("data-device-copy").boundingBox();
      expect(copyCard!.y - actionsCard!.y - actionsCard!.height).toBeGreaterThanOrEqual(20);
      await id("muse-data-learn-more").click();
      await id("data-use-details").waitFor();
      await shot(page, `data-use-${touch}`);
      await back.click();
      for (const [request, target] of [["copy", "data-device-copy"], ["reset", "muse-data-reset"]] as const) {
        await go(request);
        await page.waitForFunction(key => !location.hash.includes("?") && document.activeElement?.getAttribute("data-testid") === key, target);
        expect(await id("data-reset-phrase").count()).toBe(0);
      }
      await go("import&submit=1");
      await page.waitForFunction(() => !location.hash.includes("?"));
      await id("muse-data-import").waitFor();
      expect(await id("data-choose-file").count()).toBe(0);
      await go("import");
      await id("data-choose-file").waitFor();
      expect(writes).toEqual([]);
      await id("data-import-file").setInputFiles({ name: "garden.txt", mimeType: "text/plain", buffer: Buffer.from("Water the mint on Friday.") });
      const select = page.locator('[data-testid^="data-source-select-"]').first();
      await select.check();
      const fact = page.locator('[data-testid^="data-fact-"]').first();
      await fact.fill("Check the terrace first");
      await go("export");
      await page.waitForFunction(() => !location.hash.includes("?"));
      expect(await fact.inputValue()).toBe("Check the terrace first");
      expect(await id("data-export-download").count()).toBe(0);
      await id("data-import-cancel").click();
      await id("muse-data-import").waitFor();
      expect(writes).toHaveLength(2);
      expect(writes[0]).toBe("POST /api/data-controls/imports");
      expect(writes[1]).toMatch(/^DELETE \/api\/data-controls\/imports\/[a-f0-9-]+$/);
      await id("settings-close").click();
      expect(await id("composer-input").inputValue()).toBe("Keep the garden draft");
      expect(model.requests).toEqual([]);
    } finally { await page.context().close(); }
  }, dataOptions), 45_000);

test("NXW-536 Data controls refuses an invalid caller and does not turn a held reset into a ready form", () => fixture(async f => {
  const page = await f.open(f.mac, 1280), id = (key: string) => page.getByTestId(key);
  try {
    await id("composer-input").waitFor();
    let mode = "changed";
    await page.route(f.origin + overview, async route => {
      const result = await (await route.fetch()).json();
      if (mode === "changed") result.caller.device = "other";
      if (mode === "collector") result.collector.sending = true;
      if (mode === "reset") result.resetPending = true;
      await route.fulfill({ json: result });
    });
    await page.evaluate(() => { location.hash = "#/settings/data?review=import"; });
    await id("data-retry").waitFor({ timeout: 4500 });
    expect(await id("muse-data-training").count()).toBe(0);
    mode = "collector";
    await id("data-retry").click();
    await id("data-retry").waitFor();
    expect(await id("data-import-file").count()).toBe(0);
    mode = "reset";
    await id("data-retry").click();
    await id("data-reset-pending").waitFor();
    for (const target of ["reset", "import", "export", "archived"]) expect(await id("muse-data-" + target).isDisabled()).toBeTrue();
    await shot(page, "data-held");
  } finally { await page.context().close(); }
}, dataOptions), 35_000);

test("NXW-537/539/543 unavailable archives and a pending result take precedence over a new destination", () => fixture(async f => {
  const chat = await listedChat(f, "Terrace");
  await f.json(path(chat), "PATCH", { archived: true });
  const page = await f.open(f.phone, 375, { touch: true }), id = (key: string) => page.getByTestId(key);
  try {
    page.setDefaultTimeout(5500);
    await id("composer-input").waitFor();
    await page.route(f.origin + archives, async route => {
      const result = await (await route.fetch()).json();
      result.items[0].review.scope.epoch++;
      await route.fulfill({ json: result });
    }, { times: 1 });
    await page.evaluate(() => { location.hash = "#/settings/data?review=archived"; });
    await id("data-retry").waitFor();
    expect(await id("archived-empty").count()).toBe(0);
    expect(await id(`archived-delete-${chat}`).count()).toBe(0);
    await id("data-retry").click();
    await id(`archived-open-${chat}`).waitFor();
    await id("settings-close").click();
    const settings = await f.json("/api/settings");
    await page.evaluate(key => {
      sessionStorage.setItem(key, JSON.stringify({ requestId: crypto.randomUUID(), kind: "import" }));
      location.hash = "#/settings/data?review=export";
    }, `ox.data-controls.request.${settings.host.id}.${settings.profile.id}`);
    await id("data-import-result").waitFor();
    expect(await id("data-export-download").count()).toBe(0);
    expect((await view(f, chat)).summary.archived).toBeTrue();
  } finally { await page.context().close(); }
}, dataOptions), 35_000);

test("NXW-537/538 the original archive confirmation cannot delete an entry restored by a peer", () => fixture(async f => {
  const model = await useModel(f);
  const first = await listedChat(f, "Terrace"), second = await listedChat(f, "Terrace");
  for (const id of [first, second]) await f.json(path(id), "PATCH", { archived: true });
  const page = await f.open(f.mac, 1280, { hash: "#/settings/data?review=archived" });
  const id = (key: string) => page.getByTestId(key), writes: string[] = [];
  try {
    page.setDefaultTimeout(5000);
    await id("archived-list").waitFor();
    const revision = await page.evaluate(async original => {
      const reply = await fetch("/api/conversations/archived");
      return (await reply.json()).items.find((row: { id: number }) => row.id === original).review.revision;
    }, first);
    const target = `#/settings/data?review=archived&id=${first}&revision=${revision}`;
    const open = () => page.evaluate(value => { location.hash = value; }, target);
    page.on("request", r => { if (r.method() !== "GET" && r.url().includes("/api/conversations/")) writes.push(new URL(r.url()).pathname); });
    await open();
    await page.waitForFunction(key => document.activeElement?.getAttribute("data-testid") === key, `archived-open-${first}`);
    expect(await id(`archived-delete-${first}`).evaluate(node => Math.min(node.clientWidth, node.clientHeight))).toBeGreaterThanOrEqual(44);
    await id(`archived-delete-${first}`).click();
    await id("dialog-cancel").click();
    expect(writes).toEqual([]);
    await id(`archived-delete-${first}`).click();
    await f.json(path(first), "PATCH", { archived: false });
    await id("dialog-confirm").click();
    await id("dialog-error").waitFor();
    await id("dialog-cancel").click();
    await open();
    await id("data-archive-missing").waitFor();
    expect(await id(`archived-open-${second}`).evaluate(node => node === document.activeElement)).toBeFalse();
    expect((await view(f, first)).summary.archived).toBeUndefined();
    await id(`archived-delete-${second}`).click();
    await id("dialog-confirm").click();
    await id("archived-empty").waitFor();
    expect(writes).toEqual([archived(first), archived(second)]);
    expect((await f.api(path(second))).status).toBe(404);
    expect((await view(f, first)).summary.title).toBe("Terrace");
    expect(model.requests).toEqual([]);
  } finally { await page.context().close(); }
}, dataOptions), 40_000);

test("NXW-538/542 long archived titles wrap and a lost unarchive can only be checked", () => fixture(async f => {
  await useModel(f);
  const title = "Garden planning for the entire neighborhood · 讨论周六下午去公园还是码头，再决定午饭地点";
  const chat = await listedChat(f, title);
  await f.json(path(chat), "PATCH", { archived: true });
  const page = await f.open(f.phone, 375, { hash: "#/settings/data?review=archived", touch: true, language: "zh", dark: true });
  const id = (key: string) => page.getByTestId(key), methods: string[] = [];
  try {
    page.setDefaultTimeout(5000);
    await id("archived-list").waitFor();
    await page.route(f.origin + archived(chat), async route => {
      methods.push(route.request().method());
      if (route.request().method() === "GET") return route.continue();
      expect((await route.fetch()).ok()).toBeTrue();
      await route.fulfill({ status: 503, json: { error: "Reply unavailable" } });
    });
    const text = id(`archived-open-${chat}`).locator(".setting-title");
    expect(await text.innerText()).toBe(title);
    expect(await text.evaluate(n => n.clientHeight > 24 && n.scrollWidth <= n.clientWidth + 1)).toBeTrue();
    await shot(page, "data-archive-long");
    await id(`archived-unarchive-${chat}`).click();
    await id("data-archive-check").waitFor();
    expect(await id(`archived-unarchive-${chat}`).isEnabled()).toBeFalse();
    await id("data-archive-check").click();
    await id("archived-empty").waitFor();
    expect(methods).toEqual(["PATCH", "GET"]);
    expect((await view(f, chat)).summary.archived).toBeUndefined();
  } finally { await page.context().close(); }
}, dataOptions), 35_000);

test("NXW-125/534: archiving the original moves only its recurring task and preserves the one-time reminder", () => fixture(async f => {
  const model = await useModel(f), id = await newChat(f);
  for (const [name, fields] of [["Every week", { frequency: "weekly", weekday: "wednesday", hour: 14, minute: 5 }],
    ["Just once", { frequency: "once", fireAt: new Date(Date.now() + 86_400_000).toISOString() }]] as const) {
    const input = { name, ...fields, prompt: "Only for this fixture", conversation: "current", timeZone: "America/Los_Angeles", purpose: name };
    model.plan = req => req.messages.at(-1)?.role === "user"
      ? callTool("execute", { purpose: name, source: `return await ox.schedule.create(${JSON.stringify(input)});` }) : completions("Recorded.");
    await f.json(`${path(id)}/messages`, "POST", { text: name });
    const waiting = await f.until(() => view(f, id), v => v.pendingPrompt || !v.busy);
    expect(waiting.pendingPrompt).toMatchObject({ options: expect.arrayContaining(["Approve"]) });
    expect((await list(f)).find(row => row.id === id)?.sideActions).toBeUndefined();
    await f.json(`${path(id)}/respond`, "POST", { promptId: waiting.pendingPrompt.id, answer: "Approve" });
    expect(await f.until(() => view(f, id), v => !v.busy)).toMatchObject({ busy: false, error: null });
  }
  const schedules = async () => (await f.json("/api/schedules")).schedules as { name: string; id: string; conversationId: number }[];
  const before = await schedules();
  expect(before).toHaveLength(2);
  expect(before.every(task => task.conversationId === id)).toBeTrue();
  const weekly = before.find(task => task.name === "Every week")!;
  expect(await f.json(`/api/schedules/${weekly.id}`, "PUT", { enabled: false })).toMatchObject({ state: "paused" });
  const requests = model.requests.length, review = await latest(f, id);
  expect((await change(f, id, review, { archived: true })).status).toBe(200);
  const { id: main } = await f.json("/api/conversations/main");
  expect(main).toBeNumber();
  expect(main).not.toBe(id);
  for (const task of before) expect((await schedules()).find(item => item.id === task.id)?.conversationId)
    .toBe(task.name === "Just once" ? id : main);
  expect((await schedules()).find(item => item.id === weekly.id)).toMatchObject({ state: "paused" });
  expect((await view(f, id)).summary.archived).toBeTrue();
  expect((await list(f)).find(row => row.id === id)?.sideActions).toBeUndefined();
  expect((await remove(f, id, review)).status).toBe(409);
  await f.json(path(id), "PATCH", { archived: false });
  expect((await schedules()).find(item => item.name === "Every week")?.conversationId).toBe(main);
  await f.json(path(id), "PATCH", { archived: true });
  expect((await restore(f, (await rows(f))[0]!)).status).toBe(200);
  expect((await schedules()).find(item => item.name === "Every week")?.conversationId).toBe(main);
  expect((await schedules()).find(item => item.name === "Just once")?.conversationId).toBe(id);
  expect(model.requests).toHaveLength(requests);
}, dataOptions, { name: "side-archive", browser: false }), 60_000);

test("NXW-126: a stale delete never interrupts an active request, held correction or attachment upload", () => fixture(async f => {
  const model = await useModel(f), id = await ask(f, "Original task"), review = await latest(f, id);
  model.hold();
  try {
    await f.json(`${path(id)}/messages`, "POST", { text: "Still working" });
    expect(await f.until(async () => model.active, n => n === 1)).toBe(1);
    expect((await remove(f, id, review)).status).toBe(409);
    expect((await view(f, id)).busy).toBeTrue();
    const queue = crypto.randomUUID();
    await f.json(`${path(id)}/messages`, "POST", { queue, text: "Wait for me" });
    await f.json(`${path(id)}/stop`, "POST", {});
    const shown = await f.until(() => view(f, id), value => !value.busy && value.queued[0]?.held);
    expect(shown).toMatchObject({ busy: false, queued: [{ id: queue, held: true }] });
    expect((await list(f)).find(row => row.id === id)?.sideActions).toBeUndefined();
    expect((await remove(f, id, review)).status).toBe(409);
    expect((await f.json(`${path(id)}/queued/${queue}`, "DELETE")).text).toBe("Wait for me");
  } finally { model.release(); }
  const current = await latest(f, id);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const original = f.host.profile.writeFile.bind(f.host.profile);
  f.host.profile.writeFile = async (...args) => {
    if (args[0].endsWith("/plan.txt")) { entered.resolve(); await resume.promise; }
    return original(...args);
  };
  const upload = native(f.origin + `${path(id)}/attachments?name=plan.txt`, { method: "POST",
    headers: { origin: f.origin, cookie: f.phone }, body: "Original attachment" });
  try {
    await Promise.race([entered.promise, upload.then(() => { throw Error("Attachment did not reach its owner"); })]);
    expect((await remove(f, id, current)).status).toBe(409);
  } finally { resume.resolve(); f.host.profile.writeFile = original; }
  expect((await upload).status).toBe(201);
  const file = `/api/files/content?path=${encodeURIComponent(`conversations/${id}/plan.txt`)}`;
  expect(await (await f.api(file)).text()).toBe("Original attachment");
  expect((await remove(f, id, current)).status).toBe(409);
  const other = await ask(f, "Other conversation");
  expect((await remove(f, id, await latest(f, id))).status).toBe(200);
  expect((await f.api(path(id))).status).toBe(404);
  expect((await f.api(file)).ok).toBeFalse();
  expect((await view(f, other)).summary.title).toBe("Other conversation");
}, enabled, { name: "side-safe-removal", browser: false }), 65_000);

test("NXW-126: the full workspace reports an offscreen Side draft, not its words", () => fixture(async f => {
  await useModel(f);
  const id = await ask(f, "Trip ideas"), other = await ask(f, "Museum");
  const page = await f.open(f.phone, 390, { hash: `#/c/${id}`, touch: true });
  try {
    await page.addInitScript(() => Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, previewWorkspace() {} }));
    await page.reload();
    const input = page.getByTestId("composer-input");
    await input.fill("Keep the original words");
    await page.goto(f.origin + "/#/main");
    await input.waitFor();
    const session = await page.evaluate(async () => (await fetch("/api/session")).json());
    const scope = { profile: session.profile.id, device: session.device.id, epoch: f.host.contentEpoch };
    const clear = (chat: number, device = scope.device) => page.evaluate(value =>
      (window as Window & { openoxSideChatReady?: (input: object) => Promise<boolean> }).openoxSideChatReady?.(value), { ...scope, device, chat });
    expect(await clear(id)).toBeFalse();
    expect(await clear(other)).toBeTrue();
    expect(await clear(other, "different")).toBeFalse();
    await page.goto(f.origin + `/#/c/${id}`);
    expect(await input.inputValue()).toBe("Keep the original words");
    await input.fill("");
    expect(await clear(id)).toBeTrue();
    await page.getByTestId("attach-input").setInputFiles({ name: "ticket.txt", mimeType: "text/plain", buffer: Buffer.from("Ticket") });
    await page.getByTestId("attachment-chip").waitFor();
    await page.goto(f.origin + "/#/main");
    await input.waitFor();
    expect(await clear(id)).toBeFalse();
    await page.goto(f.origin + `/#/c/${id}`);
    await page.getByTestId("attachment-chip").waitFor();
    await shot(page, "retained-file");
  } finally { await page.context().close(); }
}, enabled, { name: "side-parked" }), 60_000);

test("NXW-128b: all four Side touch actions stay reachable on a compact and rotated page", () => fixture(async f => {
  await useModel(f);
  const id = await ask(f, "Gallery visit");
  const page = await f.open(f.phone, 375, { touch: true });
  try {
    await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
    const row = page.getByTestId(`conversation-${id}`);
    const sizes: number[] = [];
    for (const [width, height] of [[375, 812], [812, 375]] as const) {
      await page.setViewportSize({ width, height });
      await row.click({ button: "right" });
      const menu = page.getByTestId("row-menu");
      await menu.waitFor({ timeout: 5_000 });
      const actions = menu.getByRole("menuitem");
      expect(await actions.allTextContents()).toEqual(["Rename", "Pin", "Archive", "Delete"]);
      sizes.push(...await actions.evaluateAll(items => items.map(item => (item as HTMLElement).offsetHeight)));
      const rect = await menu.boundingBox();
      expect(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height).toBeTrue();
      await shot(page, `side-menu-${width}`);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
    }
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
  } finally { await page.context().close(); }
}, enabled, { name: "side-touch" }), 60_000);

test("NXW-128c: the paired renderer recognizes only its own departure, without hiding an unrelated deletion", () => fixture(async f => {
  await useModel(f);
  const { id: main } = await f.json("/api/conversations/main", "POST", {});
  await ask(f, "Keep the lunch plan", main);
  const id = await ask(f, "Gallery visit"), other = await ask(f, "Train tickets");
  const page = await f.open(f.phone, 390, { hash: `#/c/${id}`, touch: true });
  try {
    await page.addInitScript(() => Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, previewWorkspace() {} }));
    await page.reload();
    await page.getByText("Gallery visit", { exact: true }).last().waitFor();
    const session = await page.evaluate(async () => (await fetch("/api/session")).json());
    const scope = { chat: id, profile: session.profile.id, device: session.device.id, epoch: f.host.contentEpoch };
    const hold = (request: string) => page.evaluate(input => Reflect.get(window, "openoxSideChatReady")(input), { ...scope, request });
    const release = (request: string, changed: boolean) => page.evaluate(({ request, changed }) =>
      Reflect.get(window, "openoxFinishSideChat")(request, changed), { request, changed });
    const held = () => page.evaluate(() => document.documentElement.inert);
    const first = crypto.randomUUID(), second = crypto.randomUUID();
    expect(await hold(first)).toBeTrue();
    expect(await held()).toBeTrue();
    expect(await hold(second)).toBeFalse();
    expect(await release(second, true)).toBeFalse();
    expect(await held()).toBeTrue();
    expect(await release(first, false)).toBeTrue();
    expect(await held()).toBeFalse();
    expect(page.url()).toEndWith(`#/c/${id}`);
    expect(await hold(second)).toBeTrue();
    const seen = page.waitForResponse(res => new URL(res.url()).pathname === path(id) && res.status() === 404, { timeout: 8_000 });
    expect((await remove(f, id, await latest(f, id))).status).toBe(200);
    await seen;
    expect(await release(second, true)).toBeTrue();
    await page.waitForURL("**/#/main");
    await page.getByText("Keep the lunch plan", { exact: true }).last().waitFor();
    expect(await held()).toBeFalse();
    expect(await page.getByTestId("toast-error").count()).toBe(0);
    await shot(page, "side-return-main");
    await page.goto(f.origin + `/#/c/${other}`);
    await page.getByText("Train tickets", { exact: true }).last().waitFor();
    expect((await remove(f, other, await latest(f, other))).status).toBe(200);
    await page.getByTestId("toast-error").filter({ hasText: "no longer available" }).waitFor({ timeout: 8_000 });
    expect(await held()).toBeFalse();
  } finally { await page.context().close(); }
}, enabled, { name: "side-return" }), 60_000);

test.if(process.platform === "darwin")("NXW-124/127, NXW-228a: paired Swift edits and a branch check stale peers, lost responses and actual departure", async () => {
  const work = await mkdtemp(join(tmpdir(), "side-chat-caller-"));
  try {
    const app = await workspaceCaller(work, "workspace-side-chats");
    await fixture(async f => {
      const model = await useModel(f), id = await ask(f, "Class timetable"), other = await ask(f, "Museum");
      await ask(f, "Later question", other);
      const before = model.requests.length, writes: string[] = [];
      const operations: string[] = [];
      const handler = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(req: Request, mutation: boolean, next: () => Promise<T>) => {
        const result = await handler(req, mutation, next);
        if (new URL(req.url).pathname.startsWith(branchPath(other))) {
          operations.push(req.method);
          if (mutation) throw new HTTPError(503, "Lost response after Branch");
        }
        if (mutation && new URL(req.url).pathname.endsWith("/side")) {
          writes.push(req.method);
          if (writes.length === 1) throw new HTTPError(503, "Lost response after rename");
        }
        return result;
      };
      const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id, id, other };
      const child = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output.trim()).toBe("Side actions verified");
      expect(writes).toEqual(["PATCH", "PATCH", "PATCH", "DELETE"]);
      expect(operations).toEqual(["POST", "GET"]);
      const rows = await list(f);
      expect(rows.filter(row => row.archived).map(row => row.id)).toEqual([id]);
      const remaining = rows.filter(row => !row.archived);
      expect(remaining).toHaveLength(1);
      const kept = await detail(f, remaining[0]!.id);
      expect(kept.blocks.map(block => block.kind)).toMatchObject([{ text: "Museum" }, { items: [{ text: "Answer 2" }] }]);
      expect((await view(f, id)).summary).toMatchObject({ title: "Pottery · 周四", archived: true, favorite: true });
      expect((await f.api(path(other))).status).toBe(404);
      expect((await f.json("/api/conversations/main")).id).toBeNull();
      expect(model.requests).toHaveLength(before);
    }, branches, { name: "side-paired", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { callTool, newChat, useModel, view } from "./fixtures/held-model";
import { discoverySettings } from "./fixtures/discovery-records";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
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

test("NXW-125: archiving the original moves only its recurring task and preserves the one-time reminder", () => fixture(async f => {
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
  expect(model.requests).toHaveLength(requests);
}, enabled, { name: "side-archive", browser: false }), 60_000);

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

test.if(process.platform === "darwin")("NXW-124/127: paired Swift edits check stale peers, a lost response and actual departure", async () => {
  const work = await mkdtemp(join(tmpdir(), "side-chat-caller-"));
  try {
    const app = await workspaceCaller(work, "workspace-side-chats");
    await fixture(async f => {
      const model = await useModel(f), id = await ask(f, "Class timetable"), other = await ask(f, "Museum");
      const before = model.requests.length, writes: string[] = [];
      const handler = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(req: Request, mutation: boolean, next: () => Promise<T>) => {
        const result = await handler(req, mutation, next);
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
      expect((await view(f, id)).summary).toMatchObject({ title: "Pottery · 周四", archived: true, favorite: true });
      expect((await f.api(path(other))).status).toBe(404);
      expect((await f.json("/api/conversations/main")).id).toBeNull();
      expect(model.requests).toHaveLength(before);
    }, enabled, { name: "side-paired", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

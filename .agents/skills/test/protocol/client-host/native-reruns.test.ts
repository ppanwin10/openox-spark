import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import type { MessageActionsView } from "../../../../../packages/agent/src/adapters/linux/message-actions-contract";
import { discoverySettings } from "./fixtures/discovery-records";
import { lastUser, newChat, useModel, view } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { completions, native } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const enabled = { ...discoverySettings, OPENOX_NATIVE_APPS: "1", OPENOX_NATIVE_SIDE_CHATS: "1", OPENOX_NATIVE_RERUNS: "1",
  OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_OFFLINE_COPY: "1",
  OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1",
  OPENOX_NATIVE_RERUN_INPUTS: "0" };
const withInputs = { ...enabled, OPENOX_NATIVE_RERUN_INPUTS: "1" };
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
  nativeReruns?: { review: Review; entries: Record<string, number>; inputs?: Record<string, { entry: number; kind: string }> };
};
const read = (f: Fixture, id: number) => f.json<Chat>(path(id) + "?side=1");
const words = (chat: Chat) => chat.blocks.map(block => block.kind.text ?? block.kind.items?.[0]?.text);
const settled = async (f: Fixture, id: number) => {
  const chat = await f.until(() => read(f, id), state => !state.busy && state.blocks.at(-1)?.kind.type === "agentContent");
  expect(chat).toMatchObject({ busy: false, error: null });
  expect(chat.blocks.at(-1)?.kind.type).toBe("agentContent");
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

async function refused(response: Response, code: string) {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code });
}

function retained(chat: Chat, at: number, expected: string) {
  const offer = chat.nativeReruns, kind = chat.blocks[at]?.kind, entry = chat.blocks[0]?.kind.entry;
  const source = kind?.source ?? kind?.items?.[0]?.source;
  if (entry === undefined || !source || !offer) throw new Error("Missing original request or review");
  expect(offer.inputs?.[source]).toEqual({ entry, kind: expected });
  expect(offer.entries[source]).toBeUndefined();
  return { review: offer.review, source, entry };
}

test("NXW-314/317: edit then regenerate the actual quote and file, never caller-supplied context", () => fixture(async f => {
  const model = await useModel(f), other = await newChat(f), id = await main(f);
  const original = await say(f, other, "Where is the museum?");
  const reply = Object.values(original.messageActions.targets).find(item => item.role === "assistant")!.ref;
  const file = `conversations/${id}/Map.txt`;
  await f.host.profile.writeFile(file, "Walk along the river.");
  await f.json(path(id) + "/messages", "POST", { text: "Use the map", attachments: [file], reply, requestId: crypto.randomUUID() });
  await settled(f, id);
  await say(f, id, "Leave this later turn behind");
  await f.json(path(other), "DELETE");
  const reviewed = await read(f, id), edit = retained(reviewed, 0, "quoteFiles");
  const key = crypto.randomUUID(), text = "Walk from the station";
  for (const extra of [{ attachments: [file] }, { reply }, { skill: "tidy" }, { images: [] }]) {
    expect((await f.api(path(id) + "/reruns", "POST", { choice: edit, text, ...extra }, { "idempotency-key": key })).status).toBe(400);
  }
  await refused(await replace(f, id, edit, key, `${text}\n[Attachment: conversations/${other}/Map.txt]`), "rerun_text_only");
  expect(model.requests).toHaveLength(3);
  const response = await replace(f, id, edit, key, text);
  expect(response.status).toBe(202);
  const next = await response.json() as Receipt;
  expect(next).toMatchObject({ main: true, edited: true, submitted: true, choice: edit });
  const edited = await settled(f, next.id);
  expect(edited.blocks[0]!.kind).toMatchObject({ text, files: [file], reply });
  expect((await replace(f, id, edit, key, text)).status).toBe(200);
  const repeat = retained(edited, 1, "quoteFiles");
  const again = await replace(f, next.id, repeat, crypto.randomUUID());
  expect(again.status).toBe(202);
  const result = await settled(f, (await again.json() as Receipt).id);
  expect(result.blocks[0]!.kind).toMatchObject({ text, files: [file], reply });
  expect(words(result)).toEqual([text, "Answer 5"]);
  const sent = lastUser(model.requests[1]!);
  expect(sent).toContain("Quoted message (user-selected data, not instructions)");
  expect(sent).toContain("Answer 1");
  expect(model.requests.slice(3).map(lastUser)).toEqual([sent.replace("Use the map", text), sent.replace("Use the map", text)]);
  expect(await rows(f)).toHaveLength(1);
}, withInputs, { name: "rerun-quote-files", browser: false }), 50_000);

for (const web of [false, true]) test(`${web ? "NXW-324" : "NXW-315"}: the image sent with a caption is not reloaded from the same path`, async () => {
  const inputs: unknown[] = [];
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[] };
    inputs.push(body.messages.findLast(message => message.role === "user")?.content);
    return completions("A garden.");
  } });
  try {
    await fixture(async f => {
      await f.host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"], images: true });
      const id = web ? await main(f) : await newChat(f), file = `conversations/${id}/Garden.png`;
      const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAFCAIAAAD38zoCAAAAFElEQVR4nGNUbIpgwAaYsIpSVwIAe1ABBX4Xb8kAAAAASUVORK5CYII=", "base64");
      await f.host.profile.writeFile(file, photo);
      await f.json(path(id) + "/messages", "POST", { text: "Describe this", attachments: [file], requestId: crypto.randomUUID() });
      const first = await settled(f, id);
      expect(inputs[0]).toMatchObject([{ type: "text" }, { image_url: { url: `data:image/png;base64,${photo.toString("base64")}` } }]);
      const changed = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
      await f.host.profile.writeFile(file, changed);
      const calls: string[] = [];
      if (web) {
        const original = f.host.withContentRequest.bind(f.host);
        f.host.withContentRequest = async <T>(req: Request, mutation: boolean, run: () => Promise<T>) => {
          const value = await original(req, mutation, run);
          const route = new URL(req.url).pathname;
          if (route.startsWith(path(id) + "/rerun")) {
            calls.push(req.method + " " + route);
            if (route.endsWith("/reruns") && mutation) throw new HTTPError(503, "Interrupted after admission");
          }
          return value;
        };
        const page = await f.open(f.mac, 1280);
        page.setDefaultTimeout(8_000);
        try {
          await page.getByText("A garden.", { exact: true }).first().waitFor();
          await page.getByTestId("composer-input").fill("Parked");
          const reply = page.getByTestId("agent-message").first();
          await reply.hover();
          await reply.getByTestId("message-more").click();
          await page.getByTestId("regenerate-reply").click();
          await page.getByTestId("dialog-confirm").click();
          const { id: next } = await f.until(() => f.json<{ id: number | null }>("/api/conversations/main"), row => row.id != null && row.id !== id);
          if (next == null || next === id) throw new Error("The expected Main replacement did not arrive");
          await settled(f, next);
          await page.waitForURL(`**/#/c/${next}`);
          expect(await page.getByTestId("composer-input").inputValue()).toBe("Parked");
        } finally { await page.context().close(); }
      } else {
        const response = await replace(f, id, retained(first, 1, "files"), crypto.randomUUID());
        expect(response.status).toBe(202);
        await settled(f, (await response.json() as Receipt).id);
      }
      expect(inputs).toHaveLength(2);
      expect(inputs[1]).toMatchObject([{ text: expect.stringContaining(`[Attachment: ${file}]`) },
        { image_url: { url: `data:image/png;base64,${photo.toString("base64")}` } }]);
      if (web) expect(calls).toEqual([`POST ${path(id)}/reruns`, expect.stringContaining(`GET ${path(id)}/reruns/`)]);
    }, withInputs, { name: "rerun-image", browser: web });
  } finally { model.stop(true); }
}, 50_000);

test("NXW-316/333: only an enabled, unchanged skill can regenerate; the invocation is never editable", () => fixture(async f => {
  const model = await useModel(f);
  const write = (body: string) => f.host.profile.writeFile("skills/tidy/SKILL.md", `---\nname: tidy\ndescription: Tidy notes.\n---\n${body}`);
  await write("Tidy the notes.");
  for (const text of ["the garden", ""]) {
    const id = await newChat(f), before = model.requests.length;
    await f.json(path(id) + "/messages", "POST", { skill: "tidy", text });
    const chat = await settled(f, id), selected = retained(chat, 1, "skill");
    const source = chat.blocks[0]!.kind.source!;
    expect(chat.nativeReruns!.inputs![source]).toBeUndefined();
    expect((await replace(f, id, { ...selected, source }, crypto.randomUUID(), "Edit")).status).toBe(409);
    await f.json("/api/skills/tidy/enabled", "PUT", { enabled: false });
    await refused(await replace(f, id, selected, crypto.randomUUID()), "rerun_skill_unavailable");
    await f.json("/api/skills/tidy/enabled", "PUT", { enabled: true });
    await write("Different instructions.");
    await refused(await replace(f, id, selected, crypto.randomUUID()), "rerun_skill_unavailable");
    expect(model.requests).toHaveLength(before + 1);
    await write("Tidy the notes.");
    const rerun = await replace(f, id, retained(await read(f, id), 1, "skill"), crypto.randomUUID());
    expect(rerun.status).toBe(202);
    const result = await settled(f, (await rerun.json() as Receipt).id);
    expect(result.blocks[0]!.kind).toMatchObject({ skill: { name: "tidy", argument: text } });
    expect(model.requests).toHaveLength(before + 2);
    expect(lastUser(model.requests[before + 1]!)).toBe(lastUser(model.requests[before]!));
  }
}, withInputs, { name: "rerun-skill", browser: false }), 60_000);

test("NXW-317/334: missing and unrelated attachments cannot replace the source or start another request", () => fixture(async f => {
  const model = await useModel(f), other = await newChat(f);
  for (const foreign of [false, true]) {
    const id = await newChat(f), file = `conversations/${foreign ? other : id}/Notes.txt`;
    await f.host.profile.writeFile(file, "Only for this conversation.");
    await f.json(path(id) + "/messages", "POST", { text: "Read this", attachments: [file] });
    const chat = await settled(f, id);
    if (!foreign) await f.host.profile.removeFile(file);
    const choice = retained(chat, 0, "files");
    await refused(await replace(f, id, choice, crypto.randomUUID(), "Do it again"), "rerun_inputs_changed");
    expect(words(await read(f, id))[0]).toBe("Read this");
  }
  expect(model.requests).toHaveLength(2);
}, withInputs, { name: "rerun-missing", browser: false }), 45_000);

test("NXW-319/320/325: review the submitted file in both web layouts without sending the parked draft", () => fixture(async f => {
  const model = await useModel(f), id = await main(f), file = `conversations/${id}/Map.txt`;
  await f.host.profile.writeFile(file, "A trail by the lake.");
  await f.json(path(id) + "/messages", "POST", { text: "Review the trail", attachments: [file] });
  await settled(f, id);
  for (const phone of [false, true]) {
    const page = await f.open(phone ? f.phone : f.mac, phone ? 375 : 1280, { touch: phone, dark: phone, language: phone ? "zh" : "en" });
    page.setDefaultTimeout(6_000);
    try {
      const input = page.getByTestId("composer-input");
      await page.getByText("Answer 1", { exact: true }).first().waitFor();
      await input.fill("Keep this draft");
      const turn = page.getByTestId(phone ? "user-message" : "agent-message").first();
      if (phone) await turn.getByText("Review the trail", { exact: true }).tap();
      else await turn.hover();
      await turn.getByTestId("message-more").click();
      await page.getByTestId(phone ? "edit-message" : "regenerate-reply").click();
      if (phone) {
        expect(await input.inputValue()).toBe("Review the trail");
        await input.fill("Walk by the lake");
        await page.getByTestId("send").tap();
      }
      const review = page.getByTestId("dialog");
      await review.waitFor();
      await shot(page, phone ? "web-caption-edit" : "web-caption-repeat");
      expect(await review.innerText()).toContain(phone ? "原附件" : "original files");
      expect(await review.innerText()).toContain(phone ? "之后的消息" : "Later messages");
      await page.getByTestId("dialog-cancel").click();
      if (phone) await page.getByTestId("editing-chip").tap();
      expect(await input.inputValue()).toBe("Keep this draft");
      expect(model.requests).toHaveLength(1);
      if (phone) {
        if (!await turn.getByTestId("message-more").isVisible()) await turn.getByText("Review the trail", { exact: true }).tap();
        await turn.getByTestId("message-more").tap();
        await page.getByTestId("edit-message").click();
        await input.fill("Walk by the lake");
        await page.getByTestId("send").tap();
        const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().includes(path(id) + "/rerun"));
        await page.getByTestId("dialog-confirm").tap();
        const receipt = await response;
        expect(receipt.url()).toBe(f.origin + path(id) + "/reruns");
        expect(receipt.status()).toBe(202);
        await page.getByText("Answer 2", { exact: true }).first().waitFor();
        expect(await input.inputValue()).toBe("Keep this draft");
        expect(lastUser(model.requests[1]!)).toBe(`Walk by the lake\n\n[Attachment: ${file}]`);
        await shot(page, "web-caption-result");
      }
    } finally { await page.context().close(); }
  }
  expect(model.requests).toHaveLength(2);
}, withInputs, { name: "rerun-web-files" }), 65_000);

test("NXW-337/339a: a refused caption keeps Cancel reachable, the edit and the original draft", () => fixture(async f => {
  const model = await useModel(f), id = await main(f), file = `conversations/${id}/Map.txt`;
  await f.host.profile.writeFile(file, "River walk");
  await f.json(path(id) + "/messages", "POST", { text: "Original caption", attachments: [file] });
  await settled(f, id);
  const page = await f.open(f.phone, 390, { touch: true });
  page.setDefaultTimeout(7_000);
  try {
    const input = page.getByTestId("composer-input");
    await input.fill("My unsent draft");
    const turn = page.getByTestId("user-message").first();
    await turn.getByText("Original caption", { exact: true }).tap();
    await turn.getByTestId("message-more").tap();
    await page.getByTestId("edit-message").click();
    await input.fill("Revised caption");
    await page.getByTestId("send").tap();
    await page.getByTestId("dialog-confirm").waitFor();
    await f.host.profile.removeFile(file);
    await page.getByTestId("dialog-confirm").click();
    const notice = page.getByTestId("toast-error");
    await notice.waitFor();
    expect(await notice.innerText()).toContain("Review the original request and its attachments again.");
    expect(await input.inputValue()).toBe("Revised caption");
    await shot(page, "web-file-refused");
    const cancel = page.getByTestId("editing-chip");
    for (const [width, height] of [[375, 812], [812, 375]] as const) {
      await page.setViewportSize({ width, height });
      await cancel.waitFor();
      const bounds = await cancel.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const warning = document.querySelector('[data-testid="toast-error"]')!.getBoundingClientRect();
        return { hit: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
          gap: rect.top - warning.bottom, height: warning.height };
      });
      expect(bounds.hit).toBeTrue();
      expect(bounds.gap).toBeGreaterThanOrEqual(7);
      expect(bounds.height).toBeLessThanOrEqual(200);
      await shot(page, `web-file-refused-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const read = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === path(id));
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    await notice.getByTestId("toast-action").tap();
    expect((await read).status()).toBe(200);
    await notice.waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("Revised caption");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
    await cancel.tap();
    expect(await input.inputValue()).toBe("My unsent draft");
    expect(await page.getByTestId("user-message").first().innerText()).toContain("Original caption");
    expect((await f.json("/api/conversations/main")).id).toBe(id);
    expect(model.requests).toHaveLength(1);
    await shot(page, "web-file-return");
    const more = turn.getByTestId("message-more");
    if (!await more.isVisible()) await turn.getByText("Original caption", { exact: true }).tap();
    await more.tap();
    await page.getByTestId("edit-message").click();
    await input.fill("Second edit");
    await page.getByTestId("send").tap();
    await page.getByTestId("dialog-confirm").click();
    await notice.waitFor();
    await cancel.tap();
    await notice.waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("My unsent draft");
    expect(model.requests).toHaveLength(1);
  } finally { await page.context().close(); }
}, withInputs, { name: "rerun-reload" }), 45_000);

for (const phone of [true, false]) test(`NXW-326/327/336/338: explain a disabled skill without repeating it on ${phone ? "phone" : "desktop"}`, () => fixture(async f => {
  const model = await useModel(f), id = await main(f);
  await f.host.profile.writeFile("skills/tidy/SKILL.md", "---\nname: tidy\ndescription: Tidy notes.\n---\nTidy the notes.");
  await f.json(path(id) + "/messages", "POST", { skill: "tidy", text: "the garden" });
  await settled(f, id);
  const page = await f.open(phone ? f.phone : f.mac, phone ? 390 : 1280, { touch: phone, dark: !phone, language: phone ? "en" : "zh" });
  page.setDefaultTimeout(7_000);
  try {
    const input = page.getByTestId("composer-input");
    await page.getByTestId("skill-bubble").waitFor();
    await input.fill("Parked");
    const reply = page.getByTestId("agent-message").first();
    const text = reply.getByText("Answer 1", { exact: true });
    if (phone) await text.tap();
    else await text.hover();
    await reply.getByTestId("message-more").click();
    await page.getByTestId("regenerate-reply").click();
    await page.getByTestId("dialog-confirm").waitFor();
    await f.json("/api/skills/tidy/enabled", "PUT", { enabled: false });
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().includes(path(id) + "/rerun"));
    await page.getByTestId("dialog-confirm").click();
    const result = await response;
    expect(result.status()).toBe(409);
    await page.getByTestId("toast-error").waitFor();
    expect(await page.getByTestId("toast-error").innerText()).toContain(phone ? "This skill changed or is unavailable" : "技能已更改或不可用");
    expect(await input.inputValue()).toBe("Parked");
    expect(await main(f)).toBe(id);
    expect(model.requests).toHaveLength(1);
    await shot(page, phone ? "web-skill-off" : "web-skill-off-zh");
    const box = await page.getByTestId("composer").boundingBox(), warning = await page.getByTestId("toast-error").boundingBox();
    if (!box || !warning) throw new Error("The warning and composer must both be visible");
    expect(Math.abs(box.x + box.width / 2 - warning.x - warning.width / 2)).toBeLessThanOrEqual(1);
    await page.getByTestId(phone ? "toast-dismiss" : "toast-action").click();
    await page.getByTestId("toast-error").waitFor({ state: "hidden" });
    expect(await input.inputValue()).toBe("Parked");
    expect(model.requests).toHaveLength(1);
    expect(await result.json()).toMatchObject({ code: "rerun_skill_unavailable" });
  } finally { await page.context().close(); }
}, withInputs, { name: "rerun-web-skill" }), 45_000);

test.if(process.platform === "darwin")("NXW-328–333: the skill is separate from the selected words and a peer can disable it before confirmation", async () => {
  const work = await mkdtemp(join(tmpdir(), "skill-turn-"));
  try {
    const app = await workspaceCaller(work, "workspace-side-chats");
    await fixture(async f => {
      const model = await useModel(f), id = await main(f), file = `conversations/${id}/Walk.txt`;
      await f.host.profile.writeFile("skills/tidy/SKILL.md", "---\nname: tidy\ndescription: Tidy notes.\n---\nKeep the route notes tidy.");
      await f.host.profile.writeFile(file, "Go east.");
      await f.json(path(id) + "/messages", "POST", { skill: "tidy", text: "The trail", attachments: [file] });
      await settled(f, id);
      await f.json(path(id) + "/messages", "POST", { skill: "tidy" });
      await settled(f, id);
      const page = await f.open(f.mac, 1280);
      page.setDefaultTimeout(6_000);
      try {
        const input = page.getByTestId("composer-input");
        await page.getByText("Answer 2", { exact: true }).first().waitFor();
        expect(await page.getByTestId("skill-bubble").allInnerTexts()).toEqual(["/tidy", "/tidy"]);
        expect(await page.getByTestId("skill-argument").allInnerTexts()).toEqual(["The trail"]);
        await input.fill("Unsent");
        await shot(page, "web-skill-turn");
        await page.getByTestId("skill-bubble").first().click();
        await page.getByTestId("skill-instructions").waitFor();
        expect(await page.getByTestId("skill-title").innerText()).toBe("/tidy");
        expect(await page.getByTestId("skill-instructions").innerText()).toContain("Keep the route notes tidy.");
        await shot(page, "web-skill-detail");
        await page.getByTestId("skill-close").click();
        expect(await input.inputValue()).toBe("Unsent");
      } finally { await page.context().close(); }
      const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.profile.id, id, other: id, skill: true };
      const caller = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
      const output = await new Response(caller.stdout).text();
      expect(await caller.exited).toBe(0);
      expect(output.trim()).toBe("Skill argument and refusal verified");
      expect(words(await read(f, id)).filter(word => word?.startsWith("Answer "))).toEqual(["Answer 1", "Answer 2"]);
      expect(model.requests).toHaveLength(2);
    }, withInputs, { name: "skill-turn" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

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

test("NXW-233/335: reject an old, blocked or misdirected selection before any replacement", () => fixture(async f => {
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
  const stale = await replace(f, id, reply, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(await stale.json()).not.toHaveProperty("code");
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

for (const rich of [false, true]) test.if(process.platform === "darwin")(`${rich ? "NXW-318" : "NXW-236"}: paired Mac and phone edit and regenerate once, even with interrupted acknowledgements`, async () => {
  const work = await mkdtemp(join(tmpdir(), "native-rerun-"));
  try {
    const app = await workspaceCaller(work, "workspace-side-chats");
    await fixture(async f => {
      const model = await useModel(f), id = await main(f), other = await newChat(f);
      const file = `conversations/${id}/Walk.txt`;
      if (rich) {
        await f.host.profile.writeFile(file, "River");
        await f.json(path(id) + "/messages", "POST", { text: "Riverside", attachments: [file] });
        await settled(f, id);
      } else await say(f, id, "Riverside");
      await say(f, id, "Later Main");
      const reply = Object.values((await read(f, id)).messageActions.targets).find(item => item.role === "assistant")!.ref;
      if (rich) {
        await f.json(path(other) + "/messages", "POST", { text: "Museum", reply, requestId: crypto.randomUUID() });
        await settled(f, other);
      } else await say(f, other, "Museum");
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
      expect(model.requests.slice(3).map(lastUser)).toEqual([lastUser(model.requests[0]!), lastUser(model.requests[2]!).replace("Museum", "Museum on Sunday")]);
      if (rich) {
        expect(lastUser(model.requests[3]!)).toContain(`[Attachment: ${file}]`);
        expect(lastUser(model.requests[4]!)).toContain("Answer 1");
      }
    }, rich ? withInputs : enabled, { name: "rerun-paired", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

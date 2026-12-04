import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";

// Uploads (AS-35, decision 0056's fifth round): with OPENOX_MUSE_APP_SHELL a chat attachment of any type, or a Files upload into the Profile, may be up to 1 GiB,
// streamed to disk. Each Host runs in its own process, so its memory is measured apart from the test's.
const MiB = 1024 * 1024, GiB = 1024 * MiB;
const gates = (shell: boolean) => ({ OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1",
  OPENOX_MUSE_APP_SHELL: shell ? "1" : "0" });
type Running = { child: ReturnType<typeof Bun.spawn>; origin: string; token: string; data: string; files: string; staging: string };

const prompts: string[] = [];
const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-uploads", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (request.method === "GET") return Response.json({ object: "list", data: [{ id: "fixture", object: "model" }] });
  prompts.push(await request.text());
  return new Response(chunk({ role: "assistant", content: "I see the recording." }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
} });

let off: Running, on: Running;
const call = (host: Running, path: string, init: RequestInit = {}) => fetch(`${host.origin}${path}`,
  { ...init, headers: { authorization: `Bearer ${host.token}`, ...init.headers } });
const json = (host: Running, path: string, method: string, body: unknown) => call(host, path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

async function start(shell: boolean): Promise<Running> {
  const data = await mkdtemp(join(tmpdir(), "openox-uploads-"));
  const child = Bun.spawn([process.execPath, `${ROOT}/apps/linux/src/main.ts`, "serve", "--data", data, "--port", "0", "--name", "uploads"],
    { stdout: "pipe", stderr: "ignore", env: { ...Bun.env, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ...gates(shell) } });
  const reader = child.stdout.getReader();
  let output = "";
  for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
    const { value, done } = await reader.read();
    if (done) break;
    output += new TextDecoder().decode(value);
    const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
    if (!port) continue;
    void (async () => { while (!(await reader.read()).done); })().catch(() => {});
    const issued = Bun.spawn([process.execPath, `${ROOT}/apps/linux/src/main.ts`, "token", "--name", "uploads-test", "--data", data], { stdout: "pipe" });
    const token = /OX_HOST_TOKEN=(\S+)/.exec(await new Response(issued.stdout).text())![1]!;
    const profile = (JSON.parse(await readFile(join(data, "host.json"), "utf8")) as { profile: { id: string } }).profile.id;
    const host = { child, origin: `http://127.0.0.1:${port}`, token, data, files: join(data, "profiles", profile, "files"), staging: join(data, "profiles", profile, "state", "staging") };
    expect((await json(host, "/api/settings/providers/custom", "PUT", { name: "Scripted", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] })).status).toBe(200);
    return host;
  }
  child.kill();
  throw new Error(`Host did not start: ${output}`);
}

const conversation = async (host: Running) => ((await (await json(host, "/api/conversations", "POST", {})).json()) as { id: number }).id;
const attach = (host: Running, id: number, name: string, body: BodyInit, init: RequestInit = {}) =>
  call(host, `/api/conversations/${id}/attachments?name=${encodeURIComponent(name)}`, { ...init, method: "POST", body });
const stored = async (host: Running, id: number) => (await readdir(join(host.files, "conversations", String(id))).catch(() => [] as string[]))
  .filter(name => !["conversation.json", "turns.jsonl"].includes(name));
const staged = (host: Running) => readdir(host.staging);

function pattern(total: number, size = MiB, pause = 0) {
  let sent = 0, sha256 = "";
  const hash = new Bun.CryptoHasher("sha256");
  const body = new ReadableStream<Uint8Array>({ async pull(controller) {
    if (sent >= total) { controller.close(); return; }
    if (pause) await Bun.sleep(pause);
    const bytes = new Uint8Array(Math.min(size, total - sent)).fill((sent / size) % 251);
    sent += bytes.length;
    hash.update(bytes);
    controller.enqueue(bytes);
  } });
  return { body, sent: () => sent, digest: () => sha256 ||= hash.digest("hex") };
}
async function digest(stream: ReadableStream<Uint8Array>) {
  const hash = new Bun.CryptoHasher("sha256");
  let size = 0;
  for await (const bytes of stream) { hash.update(bytes); size += bytes.length; }
  return { size, sha256: hash.digest("hex") };
}
const rss = (host: Running) => Number(Bun.spawnSync(["ps", "-o", "rss=", "-p", String(host.child.pid)]).stdout.toString().trim()) * 1024;
async function growth(host: Running, work: () => Promise<void>) {
  const base = rss(host);
  let peak = base;
  const timer = setInterval(() => { peak = Math.max(peak, rss(host)); }, 40);
  try { await work(); } finally { clearInterval(timer); }
  return Math.max(peak, rss(host)) - base;
}
async function settled(host: Running) {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(50)) if (!(await staged(host)).length) return [];
  return staged(host);
}
const refusal = async (response: Response) => ({ status: response.status, text: await response.text() });

beforeAll(async () => { [off, on] = await Promise.all([start(false), start(true)]); }, 60_000);
afterAll(async () => {
  for (const host of [off, on]) if (host) { host.child.kill("SIGTERM"); await host.child.exited; await rm(host.data, { recursive: true, force: true }); }
  model.stop(true);
});

test("Uploads AS-35a with the gate off, attachments keep today's limits, messages and 210 MiB server limit; a 40 MiB recording still fails in the store", async () => {
  const id = await conversation(off);
  const declared = (name: string, size: number) => attach(off, id, name, pattern(size, MiB, 50).body, { headers: { "content-length": String(size) } });
  expect(await refusal(await declared("notes.txt", 32 * MiB + 1))).toEqual({ status: 413, text: JSON.stringify({ error: "Files are limited to 32 MiB" }) });
  expect(await refusal(await declared("clip.mp4", 200 * MiB + 1))).toEqual({ status: 413, text: JSON.stringify({ error: "Audio and video files are limited to 200 MB" }) });
  expect(await refusal(await declared("clip.mp4", 210 * MiB + 1))).toEqual({ status: 413, text: "" });
  expect(await refusal(await attach(off, id, "Screen Recording.mov", new Uint8Array(40 * MiB)))).toEqual({ status: 400, text: JSON.stringify({ error: "File exceeds size limit" }) });
  expect(await stored(off, id)).toEqual([]);
}, 60_000);

test("Uploads AS-35b with the gate on, a 900 MB recording streams to disk with the Host's memory low, is byte-identical, downloads as a stream and is attached by path", async () => {
  const id = await conversation(on);
  expect((await attach(on, id, "Screen Recording.mov", new Uint8Array(40 * MiB))).status).toBe(201);
  for (const host of [off, on]) {
    const chat = await conversation(host);
    expect((await attach(host, chat, "notes.txt", "\uFEFFsmall notes")).status).toBe(201);
    expect(new Uint8Array(await readFile(join(host.files, "conversations", String(chat), "notes.txt")))).toEqual(new TextEncoder().encode("small notes"));
  }
  const upload = pattern(900_000_000);
  let entry = { path: "", name: "", size: 0 };
  const uploading = await growth(on, async () => {
    const response = await attach(on, id, "recording.mov", upload.body);
    expect(response.status).toBe(201);
    entry = await response.json() as typeof entry;
  });
  expect(entry).toMatchObject({ path: `conversations/${id}/recording.mov`, name: "recording.mov", size: 900_000_000 });
  expect(uploading).toBeLessThan(900_000_000 / 4);
  expect(await digest(Bun.file(join(on.files, entry.path)).stream())).toEqual({ size: 900_000_000, sha256: upload.digest() });
  expect(await staged(on)).toEqual([]);
  let downloaded = { size: 0, sha256: "" };
  const downloading = await growth(on, async () => {
    const response = await call(on, `/api/files/content?path=${encodeURIComponent(entry.path)}&download=1`);
    expect(response.status).toBe(200);
    downloaded = await digest(response.body!);
  });
  expect(downloaded).toEqual({ size: 900_000_000, sha256: upload.digest() });
  expect(downloading).toBeLessThan(900_000_000 / 4);
  const asked = prompts.length, marker = `[Attachment: ${entry.path}]`;
  const sending = await growth(on, async () => {
    expect((await json(on, `/api/conversations/${id}/messages`, "POST", { text: "What's in this recording?", attachments: [entry.path] })).status).toBe(202);
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(50)) {
      const view = await (await call(on, `/api/conversations/${id}`)).json() as { busy: boolean };
      if (!view.busy && prompts.slice(asked).some(prompt => prompt.includes(marker))) return;
    }
    throw new Error("The turn did not finish");
  });
  const prompt = prompts.slice(asked).find(prompt => prompt.includes(marker))!;
  expect(prompt.length).toBeLessThan(MiB);
  expect(sending).toBeLessThan(900_000_000 / 4);
}, 180_000);

test("Uploads AS-35c with the gate on, 1 GiB + 1 byte and 1.1 GB are refused with the 1 GiB limit named, up front by Content-Length or while streaming, leaving nothing behind", async () => {
  const id = await conversation(on);
  const limit = JSON.stringify({ error: "Files are limited to 1 GiB" });
  for (const size of [GiB + 1, 1_100_000_000]) {
    const started = Date.now();
    expect(await refusal(await attach(on, id, "too big.mov", pattern(size, MiB, 50).body, { headers: { "content-length": String(size) } }))).toEqual({ status: 413, text: limit });
    expect(Date.now() - started).toBeLessThan(5_000);
  }
  let streamed = { status: 0, text: "" };
  const memory = await growth(on, async () => { streamed = await refusal(await attach(on, id, "too big.mov", pattern(GiB + 1).body)); });
  expect(streamed).toEqual({ status: 413, text: limit });
  expect(memory).toBeLessThan(GiB / 4);
  expect(await settled(on)).toEqual([]);
  expect(await stored(on, id)).toEqual([]);
  const listed = await (await call(on, `/api/files?path=${encodeURIComponent(`conversations/${id}`)}`)).json() as { entries: { name: string }[] };
  expect(listed.entries.map(item => item.name)).not.toContain("too big.mov");
}, 120_000);

test("Uploads AS-35d with the gate on, a client that stops mid-upload leaves no partial file, and the name stays free", async () => {
  const id = await conversation(on);
  const controller = new AbortController();
  const upload = pattern(512 * MiB, 4 * MiB, 20);
  const request = attach(on, id, "aborted.mov", upload.body, { signal: controller.signal }).then(() => "answered", (error: Error) => error.name);
  for (const deadline = Date.now() + 10_000; Date.now() < deadline && upload.sent() < 64 * MiB; await Bun.sleep(20));
  expect((await staged(on)).length).toBe(1);
  controller.abort();
  expect(await request).toBe("AbortError");
  expect(await settled(on)).toEqual([]);
  expect(await stored(on, id)).toEqual([]);
  const again = await attach(on, id, "aborted.mov", "kept");
  expect(again.status).toBe(201);
  expect(((await again.json()) as { name: string }).name).toBe("aborted.mov");
}, 60_000);

test("Uploads AS-35e Files uploads into Profile storage stream up to 1 GiB with the gate on and replace a file only with overwrite; with the gate off they keep 32 MiB", async () => {
  const put = (host: Running, path: string, body: BodyInit, init: RequestInit = {}, overwrite = false) =>
    call(host, `/api/files/content?path=${encodeURIComponent(path)}${overwrite ? "&overwrite=1" : ""}`, { ...init, method: "PUT", body });
  expect(await refusal(await put(off, "Videos/trip.mov", new Uint8Array(40 * MiB)))).toEqual({ status: 413, text: JSON.stringify({ error: "Files are limited to 32 MiB" }) });
  const first = pattern(40 * MiB);
  expect((await put(on, "Videos/trip.mov", first.body)).status).toBe(201);
  expect(await digest(Bun.file(join(on.files, "Videos", "trip.mov")).stream())).toEqual({ size: 40 * MiB, sha256: first.digest() });
  expect((await put(on, "Videos/trip.mov", pattern(MiB).body)).status).toBe(409);
  const second = pattern(48 * MiB, 3 * MiB);
  expect((await put(on, "Videos/trip.mov", second.body, {}, true)).status).toBe(201);
  expect(await digest(Bun.file(join(on.files, "Videos", "trip.mov")).stream())).toEqual({ size: 48 * MiB, sha256: second.digest() });
  expect(await refusal(await put(on, "Videos/long.mov", pattern(GiB + 1, MiB, 50).body, { headers: { "content-length": String(GiB + 1) } })))
    .toEqual({ status: 413, text: JSON.stringify({ error: "Files are limited to 1 GiB" }) });
  expect(await staged(on)).toEqual([]);
  expect(await readdir(join(on.files, "Videos"))).toEqual(["trip.mov"]);
}, 60_000);

test("Uploads AS-35g with the gate on, a large attachment can be deleted from Library (checked removal fits files up to 1 GiB); with the gate off the standard bounds stand", async () => {
  type Capability = { available: boolean; version: 1; hostId: string; profileId: string; callerId: string; epoch: number; limits: { files: number; selectedBytes: number; requestBytes: number; receipts: number } };
  type Row = { path: string | null; removal?: { id: string; path: string; size: number; sha256: string; revision: string } };
  const capability = async (host: Running) => (await (await call(host, "/api/files/removals")).json()) as Capability;
  expect((await capability(off)).limits.selectedBytes).toBe(32 * MiB);
  const scope = await capability(on);
  expect(scope.limits).toEqual({ files: 20, selectedBytes: 20 * GiB, requestBytes: 32 * 1024, receipts: 1_000 });
  const id = await conversation(on);
  expect((await attach(on, id, "clip.mov", pattern(40 * MiB).body)).status).toBe(201);
  // Library › Videos lists it, with what a checked removal needs.
  const listing = (await (await call(on, "/api/library?q=&sort=modified&limit=60&category=videos")).json()) as { items: Row[] };
  const row = listing.items.find(item => item.path === `conversations/${id}/clip.mov`);
  expect(row?.removal?.size).toBe(40 * MiB);
  const removed = await json(on, "/api/files/removals", "POST", { version: 1, hostId: scope.hostId, profileId: scope.profileId, callerId: scope.callerId, epoch: scope.epoch,
    requestId: crypto.randomUUID(), confirmed: true, files: [row!.removal] });
  expect(removed.status).toBe(200);
  expect(((await removed.json()) as { receipt: { status: string } }).receipt.status).toBe("committed");
  expect(await stored(on, id)).toEqual([]);
}, 60_000);

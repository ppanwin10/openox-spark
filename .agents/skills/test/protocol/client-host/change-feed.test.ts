import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeLog } from "../../../../../apps/linux/src/change-log";
import { framePolicy, unavailablePage } from "../../../../../apps/linux/src/file-page";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";

// Decision 0105, step 2, slice 2a (CF-01…CF-05): with OPENOX_CHANGE_FEED the Host numbers every change in the workspace as its event is sent, keeps the
// number of each thing's latest change for 30 days across restarts, and tells a stream that connects with a number what changed since (or to read
// everything). With the gate off nothing changes.
const keys = ["OPENOX_CHANGE_FEED", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_MUSE_APP_SHELL"];
const saved = keys.map(key => [key, process.env[key]] as const);
afterAll(() => saved.forEach(([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; }));

type Sent = { id?: string; event: string; data: Record<string, unknown> };
type Stream = { sent: Sent[]; until(check: (sent: Sent[]) => boolean, what: string): Promise<void>; ready(): Promise<Record<string, unknown>>; close(): void };
type Fixture = { host: Host; data: string; origin: string; token: string; api(path: string, method?: string, body?: unknown): Promise<Response>;
  stream(since?: string): Promise<Stream>; chat(turns: number, id?: number, pause?: number): Promise<number> };

async function open(data: string, on: boolean) {
  for (const key of keys) process.env[key] = "1";
  if (!on) delete process.env.OPENOX_CHANGE_FEED;
  return Host.open({ data, hostID: "Change feed fixture", version: "fixture", quiet: true });
}

async function fixture(on: boolean, work: (fixture: Fixture) => Promise<void>, data?: string) {
  const own = !data;
  data ??= await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", content: "Noted." }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const host = await open(data, on);
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  const streams: Stream[] = [];
  try {
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const stream = async (since?: string) => {
      const abort = new AbortController();
      const response = await fetch(`${origin}/api/events?tab=cf-${streams.length}&visible=1${since ? `&since=${encodeURIComponent(since)}` : ""}`,
        { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
      expect(response.status).toBe(200);
      const sent: Sent[] = [], reader = response.body!.getReader(), decoder = new TextDecoder();
      let buffer = "";
      void (async () => {
        for (;;) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
            const block = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            const line = (name: string) => block.split("\n").find(row => row.startsWith(`${name}: `))?.slice(name.length + 2);
            const event = line("event");
            if (event) sent.push({ ...line("id") !== undefined ? { id: line("id") } : {}, event, data: JSON.parse(line("data") ?? "{}") });
          }
        }
      })();
      const until = async (check: (sent: Sent[]) => boolean, what: string) => {
        for (const deadline = Date.now() + 10_000; !check(sent); await Bun.sleep(20)) if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(sent)}`);
      };
      const opened: Stream = { sent, until, close: () => abort.abort(),
        ready: async () => { await until(items => items.some(item => item.event === "ready"), "ready"); return sent.find(item => item.event === "ready")!.data; } };
      streams.push(opened);
      return opened;
    };
    const chat = async (turns: number, existing?: number, pause = 0) => {
      const id = existing ?? ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
      for (let turn = 1; turn <= turns; turn++) {
        expect((await api(`/api/conversations/${id}/messages`, "POST", { text: `Note ${turn}`, requestId: crypto.randomUUID() })).status).toBe(202);
        for (const deadline = Date.now() + 30_000; ; await Bun.sleep(30)) {
          const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages?: { role: string }[] };
          if (!view.busy && view.messages?.at(-1)?.role === "assistant" && view.messages.filter(message => message.role === "user").length >= turn) break;
          if (Date.now() > deadline) throw new Error("The chat turn did not finish");
        }
        await Bun.sleep(pause);
      }
      return id;
    };
    await work({ host, data, origin, token, api, stream, chat });
  } finally {
    for (const opened of streams) opened.close();
    server.stop(true);
    model.stop(true);
    await host.close();
    if (own) await rm(data, { recursive: true, force: true });
  }
}

const numbered = (sent: Sent[]) => sent.filter(item => item.id !== undefined).map(item => ({ event: item.event, log: item.id!.split(".")[0], seq: Number(item.id!.split(".")[1]) }));

test("Change feed CF-01 (decision 0105, 2a) without OPENOX_CHANGE_FEED: events carry no number, ready and the session say nothing of a log, and a log left by an earlier start is removed", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  try {
    await writeFile(join(data, "change-log.json"), JSON.stringify({ format: 1, profile: "x", log: crypto.randomUUID(), seq: 3, floor: 0, clean: true, keys: {} }));
    await fixture(false, async ({ host, api, stream }) => {
      expect(existsSync(join(data, "change-log.json"))).toBe(false);
      expect(host.changeLog).toBeUndefined();
      const session = await (await api("/api/session")).json() as Record<string, unknown>;
      expect(session.paired).toBe(true);
      expect("changes" in session).toBe(false);
      const opened = await stream(`${crypto.randomUUID()}.1`);
      expect(await opened.ready()).toEqual({ device: expect.any(String) });
      host.emit({ type: "goals" });
      await opened.until(sent => sent.some(item => item.event === "goals"), "the goals event");
      expect(opened.sent.find(item => item.event === "goals")).toEqual({ event: "goals", data: { type: "goals" } });
    }, data);
  } finally { await rm(data, { recursive: true, force: true }); }
});

test("Change feed CF-02 (decision 0105, 2a) each change gets the next number as its event is sent; a chat changed many times keeps one entry; replies being written and the computer's power aren't numbered; a stream that connects with a number hears exactly what changed since", async () => {
  await fixture(true, async ({ host, api, stream, chat }) => {
    const session = await (await api("/api/session")).json() as { changes: { log: string; seq: number } };
    expect(session.changes).toEqual({ log: expect.stringMatching(/^[0-9a-f-]{36}$/), seq: expect.any(Number) });
    const first = await stream();
    const ready = (await first.ready()).feed as { log: string; seq: number; reload?: true };
    // No number yet: the page reads everything.
    expect(ready).toEqual({ log: session.changes.log, seq: expect.any(Number), reload: true });
    const start = ready.seq;
    host.emit({ type: "goals" });
    host.emit({ type: "host", closing: true });
    host.emit({ type: "settings" });
    // Turns apart, so the chat's events aren't sent as one (they're gathered for 100 ms).
    const id = await chat(3, undefined, 250);
    host.emit({ type: "schedules" });
    host.emit({ type: "goals" });
    await first.until(sent => sent.filter(item => item.event === "goals").length === 2, "both goals events");
    const heard = numbered(first.sent);
    // One number per change, in order, all in this log; the event's own data is as before.
    expect(heard.map(item => item.seq)).toEqual(heard.map((_, index) => start + index + 1));
    expect(new Set(heard.map(item => item.log))).toEqual(new Set([ready.log]));
    expect(first.sent.find(item => item.event === "host")).toEqual({ event: "host", data: { type: "host", closing: true } });
    expect(first.sent.filter(item => item.event === "stream").every(item => item.id === undefined)).toBe(true);
    expect(first.sent.find(item => item.event === "settings")?.data).toEqual({ type: "settings" });
    const chatNumbers = heard.filter(item => item.event === "conversation").map(item => item.seq);
    expect(chatNumbers.length).toBeGreaterThan(1);
    // What changed since the first ready: each thing once, with the number of its latest change, in number order.
    const keyOf = (item: Sent) => item.event === "conversation" ? `conversation:${item.data.id}` : item.event === "commands" ? `commands:${item.data.conversationId}` : item.event;
    const latest = new Map<string, number>();
    for (const item of first.sent) if (item.id !== undefined) { latest.delete(keyOf(item)); latest.set(keyOf(item), Number(item.id.split(".")[1])); }
    const second = await stream(`${ready.log}.${start}`);
    const caughtUp = (await second.ready()).feed as { log: string; seq: number; changed: [string, number][] };
    const last = heard.at(-1)!.seq;
    expect(caughtUp).toEqual({ log: ready.log, seq: last, changed: [...latest] });
    expect(caughtUp.changed.map(([key]) => key)).toEqual(expect.arrayContaining([`conversation:${id}`, "goals", "schedules", "settings"]));
    expect(caughtUp.changed.filter(([key]) => key === `conversation:${id}`)).toEqual([[`conversation:${id}`, Math.max(...chatNumbers)]]);
    expect(caughtUp.changed.find(([key]) => key === "goals")![1]).toBe(last);
    expect(caughtUp.changed.map(([, seq]) => seq)).toEqual([...caughtUp.changed.map(([, seq]) => seq)].sort((a, b) => a - b));
    // Since the latest number: nothing.
    const third = await stream(`${ready.log}.${last}`);
    expect(((await third.ready()).feed as { changed: unknown[] }).changed).toEqual([]);
  });
});

test("Change feed CF-03 (decision 0105, 2a) another log's number, one ahead of the log, or no number reads everything; a reset starts a new log", async () => {
  await fixture(true, async ({ host, stream }) => {
    host.emit({ type: "goals" });
    const current = host.changeLog!.current;
    for (const since of [`${crypto.randomUUID()}.1`, `${current.log}.${current.seq + 5}`, "not-a-number", undefined]) {
      const opened = await stream(since);
      expect([since, (await opened.ready()).feed]).toEqual([since, { log: current.log, seq: current.seq, reload: true }]);
      opened.close();
    }
    // A reset: the workspace's epoch moves on, and the Host says so.
    const epoch = host.contentEpoch + 1;
    Object.defineProperty(host, "contentEpoch", { get: () => epoch });
    host.emit({ type: "content", epoch });
    const after = host.changeLog!.current;
    expect(after.log).not.toBe(current.log);
    expect(after.seq).toBe(0);
    const opened = await stream(`${current.log}.${current.seq}`);
    expect((await opened.ready()).feed).toEqual({ log: after.log, seq: 0, reload: true });
    host.emit({ type: "goals" });
    await opened.until(sent => sent.some(item => item.event === "goals"), "goals in the new log");
    expect(opened.sent.find(item => item.event === "goals")!.id).toBe(`${after.log}.1`);
  });
});

test("Change feed CF-04b (decision 0105, 2a) chat changes still gathered when the Host closes are numbered before its log closes", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  try {
    const host = await open(data, true);
    const before = host.changeLog!.current, profile = host.settings.profile.id;
    host.changed(42);
    const closing = host.close();
    host.changed(43);
    await closing;
    const log = await ChangeLog.open(join(data, "change-log.json"), profile, () => {});
    const caughtUp = log.since(before.log, before.seq) as { changed: [string, number][] };
    expect(caughtUp.changed.map(([key]) => key)).toEqual(expect.arrayContaining(["conversation:42", "conversation:43"]));
    await log.close();
  } finally { await rm(data, { recursive: true, force: true }); }
});

test("Change feed CF-04c (decision 0105, 2a) a Host started again saying other settings (a gate turned off, or anything else its settings report) numbers a settings change, so a device catching up reads them again; the same settings, a token's new value, or a new log number nothing", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-")), file = join(data, "change-log.json");
  // The copy's gate counts with the app shell on, as on the owner's Host.
  const env = ["OPENOX_OFFLINE_COPY", "OPENOX_MEDIA_TOKEN", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MODEL_CHOICE"], prior = env.map(key => [key, process.env[key]] as const);
  process.env.OPENOX_ASSISTANT_VOICE = "1";
  process.env.OPENOX_RICH_ANSWERS = "1";
  // With model choice, a provider's check is in the settings too.
  process.env.OPENOX_MODEL_CHOICE = "1";
  // As the Host starts: opened, then serving.
  const start = async (where = data) => {
    const host = await open(where, true), server = await startServer(host, { hostname: "127.0.0.1", port: 0 }), { token } = await host.devices.add("Fixture reader", "cli");
    const read = async () => expect((await fetch(`http://127.0.0.1:${server.port}/api/settings`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    return { host, log: host.changeLog!, read, stop: async () => { server.stop(true); await host.close(); } };
  };
  const since = (log: ChangeLog, from: { log: string; seq: number }) => (log.since(from.log, from.seq) as { changed: [string, number][] }).changed;
  try {
    process.env.OPENOX_OFFLINE_COPY = "1";
    process.env.OPENOX_MEDIA_TOKEN = "media-token-one";
    // A new log: no device holds its numbers, so nothing is numbered for its settings.
    let started = await start();
    const first = started.log.current;
    expect(first.seq).toBe(0);
    await started.stop();
    // The same settings, then a token's new value (not in the settings a device reads): nothing, and no token in the log.
    for (const token of ["media-token-one", "media-token-two"]) {
      process.env.OPENOX_MEDIA_TOKEN = token;
      started = await start();
      expect(started.log.current).toEqual(first);
      await started.stop();
    }
    expect((await readFile(file, "utf8")).includes("media-token")).toBe(false);
    // The copy's gate turned off: a settings change, which a device with the log's number hears.
    process.env.OPENOX_OFFLINE_COPY = "0";
    started = await start();
    expect([started.log.current.log, since(started.log, first)]).toEqual([first.log, [["settings", first.seq + 1]]]);
    await started.stop();
    // Settings that changed while the Host ran (here its gate turned on again) and that a device read: the next start, saying the same, numbers nothing
    // more (the change's own event did).
    started = await start();
    process.env.OPENOX_OFFLINE_COPY = "1";
    await started.read();
    await started.stop();
    started = await start();
    expect(started.log.current.seq).toBe(first.seq + 1);
    await started.stop();
    // What's known only while running (a provider's check, here of a key saved now), sent to a device with the key: the next start, which doesn't know
    // the check yet, numbers nothing.
    started = await start();
    await started.host.providers.setKey("openai", "sk-fixture-check");
    started.host.providers.setStatus("openai", "working");
    await started.read();
    await started.stop();
    started = await start();
    expect(started.log.current.seq).toBe(first.seq + 1);
    await started.stop();
    // Anything else the settings report, changed while the Host was off (here the workspace's name in its settings file): another.
    const settingsFile = join(data, "host.json"), stored = JSON.parse(await readFile(settingsFile, "utf8")) as { profile: { name: string } };
    stored.profile.name = "Renamed while off";
    await writeFile(settingsFile, JSON.stringify(stored));
    started = await start();
    expect(since(started.log, { log: first.log, seq: first.seq + 1 })).toEqual([["settings", first.seq + 2]]);
    await started.stop();
    // A log kept by the build before this one (no mark in it): as far as its devices can tell, the settings changed.
    const older = JSON.parse(await readFile(file, "utf8")) as { log: string; seq: number; settings?: string };
    delete older.settings;
    await writeFile(file, JSON.stringify(older));
    started = await start();
    expect(since(started.log, older)).toEqual([["settings", older.seq + 1]]);
    await started.stop();
    // A brand-new log's first settings number nothing; once it has had them, a change of them is numbered.
    const other = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
    try {
      started = await start(other);
      const fresh = started.log.current;
      expect(fresh.seq).toBe(0);
      started.log.settingsAt("another mark");
      expect(since(started.log, fresh)).toEqual([["settings", 1]]);
      await started.stop();
    } finally { await rm(other, { recursive: true, force: true }); }
  } finally {
    for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
});

test("Change feed CF-03b (decision 0105, 2a) a log made under another content epoch starts again: one left by a reset that finished at start, or an epoch that moved on with no event", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  try {
    let host = await open(data, true);
    const epoch = host.contentEpoch, kept = host.changeLog!.current.log;
    await host.close();
    const file = join(data, "change-log.json"), stored = JSON.parse(await readFile(file, "utf8"));
    expect([stored.clean, stored.epoch]).toEqual([true, epoch]);
    // Unchanged: the same log.
    host = await open(data, true);
    expect(host.changeLog!.current.log).toBe(kept);
    await host.close();
    // A reset that finished before this start left the log of the workspace it erased.
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), epoch: epoch + 5 }));
    host = await open(data, true);
    const after = host.changeLog!.current;
    expect(after.log).not.toBe(kept);
    // The epoch moves on with no `content` event: the next change starts a new log.
    Object.defineProperty(host, "contentEpoch", { get: () => epoch + 9 });
    host.emit({ type: "goals" });
    expect(host.changeLog!.current.log).not.toBe(after.log);
    expect(host.changeLog!.current.seq).toBe(1);
    await host.close();
  } finally { await rm(data, { recursive: true, force: true }); }
});

test("Change feed CF-04 (decision 0105, 2a) a Host closed and started again keeps its log and what changed; one that died starts a new log", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  try {
    let before = { log: "", seq: 0 };
    await fixture(true, async ({ host }) => {
      host.emit({ type: "goals" });
      before = host.changeLog!.current;
      host.emit({ type: "library" });
      host.emit({ type: "conversation", id: 7 });
    }, data);
    const stored = JSON.parse(await readFile(join(data, "change-log.json"), "utf8"));
    expect([stored.clean, stored.log, stored.seq]).toEqual([true, before.log, before.seq + 2]);
    await fixture(true, async ({ host, stream }) => {
      // The same log, going on from its numbers (this start's own changes, such as the fixture's model, come after them).
      const now = host.changeLog!.current;
      expect(now.log).toBe(before.log);
      expect(now.seq).toBeGreaterThanOrEqual(before.seq + 2);
      const opened = await stream(`${before.log}.${before.seq}`);
      const feed = (await opened.ready()).feed as { log: string; seq: number; changed: [string, number][] };
      expect([feed.log, feed.seq, feed.changed.slice(0, 2)]).toEqual([before.log, now.seq, [["library", before.seq + 1], ["conversation:7", before.seq + 2]]]);
      // The Host dies here: its log stays open in the file.
      await host.changeLog!.flush();
      expect(JSON.parse(await readFile(join(data, "change-log.json"), "utf8")).clean).toBe(false);
      const warnings: string[] = [];
      const reopened = await ChangeLog.open(join(data, "change-log.json"), host.settings.profile.id, message => warnings.push(message));
      expect(reopened.current.log).not.toBe(before.log);
      expect(reopened.since(before.log, before.seq)).toEqual({ log: reopened.current.log, seq: 0, reload: true });
      expect(warnings).toEqual(["the change log wasn't closed, so a new one starts and every device reads everything once"]);
      await reopened.close();
    }, data);
  } finally { await rm(data, { recursive: true, force: true }); }
});

// Decision 0105 (2b-3a): what a full copy keeps current is numbered whoever changes it: the person's memory edit, the identity's document, the voice input engine.
test("Change feed CF-05b (decision 0105, 2b-3a) the person's memory edit, the identity's document and the voice input engine are numbered (review, identity, settings), as the agent's own writes are", async () => {
  const prior = process.env.OPENOX_VOICE_INPUT;
  process.env.OPENOX_VOICE_INPUT = "1";
  try {
    await fixture(true, async ({ api, stream }) => {
      const opened = await stream();
      await opened.ready();
      const heard = (event: string) => opened.until(sent => numbered(sent).some(item => item.event === event), `${event} numbered`);
      expect((await api("/api/settings/memory", "PUT", { text: "CF-05b: the person's own note" })).status).toBe(200);
      await heard("review");
      expect((await api("/api/identity/document", "PUT", { text: "CF-05b: the agent's document", expectedSourceRevision: "missing" })).status).toBe(200);
      await heard("identity");
      expect((await api("/api/voice-input", "PUT", { engine: "auto" })).status).toBe(200);
      await heard("settings");
    });
  } finally { if (prior === undefined) delete process.env.OPENOX_VOICE_INPUT; else process.env.OPENOX_VOICE_INPUT = prior; }
});

// Decision 0105 (2b-3a): a device's copy asks what changed since its own number without a stream.
test("Change feed CF-05c (decision 0105, 2b-3a) /api/changes says what a stream's ready would for a number: what changed since, or to read everything; without the change log it isn't there", async () => {
  await fixture(true, async ({ host, api, stream }) => {
    const opened = await stream();
    const start = (await opened.ready()).feed as { log: string; seq: number };
    host.emit({ type: "goals" });
    host.emit({ type: "skills" });
    await opened.until(sent => numbered(sent).length >= 2, "two changes");
    const asked = await (await api(`/api/changes?since=${start.log}.${start.seq}`)).json();
    const ready = (await (await stream(`${start.log}.${start.seq}`)).ready()).feed;
    expect(asked).toEqual(ready);
    expect(asked).toEqual({ log: start.log, seq: start.seq + 2, changed: [["goals", start.seq + 1], ["skills", start.seq + 2]] });
    expect(await (await api(`/api/changes?since=${crypto.randomUUID()}.1`)).json()).toEqual({ log: start.log, seq: start.seq + 2, reload: true });
  });
  await fixture(false, async ({ api }) => { expect((await api("/api/changes?since=x.1")).status).toBe(404); });
});

// Decision 0107 (0105, step 2, 2c): a device's full copy asks the Host about the files it keeps, as a file can change with nothing numbered.
test("Change feed CF-30h (decision 0107, 2c) POST /api/files/stat answers each path's size and time, or that it's gone (missing, outside the Profile, a folder), for up to 500 paths, only with the full copy's gate; it's a read: nothing numbered, and not a content write", async () => {
  const gates = ["OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_OFFLINE_COPY", "OPENOX_FULL_COPY"], prior = gates.map(key => [key, process.env[key]] as const);
  const stat = (api: Fixture["api"], body: unknown) => api("/api/files/stat", "POST", body);
  try {
    for (const key of gates) process.env[key] = "1";
    delete process.env.OPENOX_FULL_COPY;
    await fixture(true, async ({ api }) => { expect((await stat(api, { paths: ["files/cf30h.txt"] })).status).toBe(404); });
    process.env.OPENOX_FULL_COPY = "1";
    await fixture(true, async ({ host, data, api, stream }) => {
      const kept = "artifacts/cf30h/kept.txt", outside = join(data, "change-log.json");
      await host.profile.writeFile(kept, "CF-30h: kept");
      const { modified } = await host.profile.statFile(kept);
      const opened = await stream();
      await opened.ready();
      const answer = await stat(api, { paths: [kept, "artifacts/cf30h/missing.txt", "../outside.txt", outside, "artifacts/cf30h"] });
      expect([answer.status, existsSync(outside)]).toEqual([200, true]);
      expect(await answer.json()).toEqual({ files: [{ path: kept, size: 12, modified }, { path: "artifacts/cf30h/missing.txt", gone: true }, { path: "../outside.txt", gone: true },
        { path: outside, gone: true }, { path: "artifacts/cf30h", gone: true }] });
      expect((await stat(api, { paths: Array.from({ length: 500 }, (_, n) => `artifacts/${n}.txt`) })).status).toBe(200);
      for (const body of [{ paths: Array.from({ length: 501 }, (_, n) => `artifacts/${n}.txt`) }, { paths: kept }, { paths: [3] }, {}]) expect((await stat(api, body)).status).toBe(400);
      // A read: nothing is numbered (no Library change)…
      await Bun.sleep(300);
      expect(numbered(opened.sent)).toEqual([]);
      // …and not a content write: a workspace with a content epoch refuses a change without it, and answers this.
      Object.defineProperty(host, "contentEpoch", { get: () => 7, configurable: true });
      expect((await api("/api/files/folder", "POST", { path: "artifacts/cf30h/new" })).status).toBe(409);
      expect((await stat(api, { paths: [kept] })).status).toBe(200);
    });
  } finally { for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

// Decision 0107 (0105, step 2, 2d-1): Space pages kept with a full copy (OPENOX_KEPT_PAGES), the Host's part: a fixed page at every /kept/ address, the slots a
// Space's page reads without a card, a data write naming each Space granted its data file, and the bridge's version and top-level mode.
type Seeded = { id: string; revision: number; entry: string };
/** The page any /kept/ address answers that a device's worker doesn't hold. */
const keptPage = unavailablePage("kept");
/** A Space whose page reads its slot `notes`, both its slots granted, the data file of the second (`gone`) then removed, so its reads are refused. */
async function keptSpace(host: Host, origin: string, token: string, api: Fixture["api"], label: string): Promise<Seeded> {
  const entry = `artifacts/cf33-${label}.html`, data = (slot: string) => `artifacts/cf33-${label}-${slot}.json`;
  await host.profile.writeFile(entry, `<!doctype html><title>CF-33</title><p id="notes"></p><script>ox.space.data.read({purpose:"Show",slot:"notes"}).then(s=>{document.getElementById("notes").textContent=s.data.notes;});</script>`);
  for (const slot of ["notes", "gone"]) await host.profile.writeFile(data(slot), JSON.stringify({ version: 1, revision: 0, data: { notes: `CF-33 ${label} ${slot}`, items: [] }, receipts: [], updatedAt: null, source: null }));
  const created = await fetch(`${origin}/api/spaces`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ name: `CF-33 ${label}`, entryPath: entry }) });
  expect(created.status).toBe(201);
  let space = (await created.json() as { space: Seeded }).space;
  const entrySha256 = (await (await api(`/api/spaces/${space.id}/resources`)).json() as { entry: { sha256: string } }).entry.sha256;
  const files = (await (await api(`/api/library?category=documents&q=${encodeURIComponent(`cf33-${label}-`)}`)).json() as { items: { id: string; path: string; sha256: string }[] }).items;
  for (const slot of ["notes", "gone"]) {
    const file = files.find(item => item.path === data(slot))!;
    const granted = await api(`/api/spaces/${space.id}/data/${slot}`, "PUT", { expectedRevision: space.revision, fileId: file.id, sourceRevision: file.sha256, entrySha256, access: "readWrite", confirm: true });
    expect(granted.status).toBe(200);
    space = await granted.json() as Seeded;
  }
  await host.profile.removeFile(data("gone"));
  return { ...space, entry };
}
const allow = (api: Fixture["api"], id: string, policy: "allow" | "ask" | "block" | null = "allow") => api("/api/permissions", "PUT", { scope: "action", id, policy });
/** The page writes its slot (`notes`), as a Space's frame does: its opening, then the call. */
async function pageWrite(api: Fixture["api"], space: Seeded, notes: string) {
  const opening = /source:"([a-f0-9-]{36})"/.exec(await (await api(`/api/files/frame?path=${encodeURIComponent(space.entry)}`)).text())?.[1];
  expect(opening).toBeDefined();
  const snapshot = await (await api(`/api/spaces/${space.id}/data/notes/read`)).json() as { sourceRevision: string };
  const answer = await api("/api/canvas/call", "POST", { session: `cf33-${crypto.randomUUID()}`, path: space.entry, source: opening, function: "ox.space.data.write",
    arguments: { purpose: "Write the notes", slot: "notes", sourceRevision: snapshot.sourceRevision, requestId: crypto.randomUUID(), data: { notes, items: [] } } });
  expect(answer.status).toBe(200);
  const outcome = JSON.parse((await answer.text()).trim().split("\n").at(-1)!) as { ok?: boolean; value?: { inputApplied: boolean } };
  expect([outcome.ok, outcome.value?.inputApplied]).toEqual([true, true]);
}
test("Change feed CF-33 (decision 0107, 2d-1) with OPENOX_KEPT_PAGES every /kept/ address answers the fixed page under the frame policy, never the workspace's page; a Space lists only the slots its page reads without a card; a data write from its page, and a change to a permission that decides what pages read without a card, is a library change (naming the Space for its own, and each other Space granted the data file written); every frame's answer says its bridge's version, as the settings do, and has the top-level mode, and a copy's (kept=1) carries no opening. Off, all as before", async () => {
  const gates = ["OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_OFFLINE_COPY", "OPENOX_FULL_COPY", "OPENOX_KEPT_PAGES"], prior = gates.map(key => [key, process.env[key]] as const);
  const page = (origin: string, path: string) => fetch(`${origin}${path}`).then(async response => ({ status: response.status, policy: response.headers.get("content-security-policy"),
    body: await response.text() }));
  const frame = (api: Fixture["api"], space: Seeded, kept = false) => api(`/api/files/frame?path=${encodeURIComponent(space.entry)}${kept ? "&kept=1" : ""}`)
    .then(async response => ({ bridge: response.headers.get("x-openox-bridge"), policy: response.headers.get("content-security-policy"), body: await response.text() }));
  const readable = async (api: Fixture["api"], space: Seeded) => (await (await api(`/api/spaces/${space.id}`)).json() as { readable?: string[] }).readable;
  try {
    for (const key of gates) process.env[key] = "1";
    delete process.env.OPENOX_KEPT_PAGES;
    await fixture(true, async ({ host, origin, token, api, stream }) => {
      const settings = (await (await api("/api/settings")).json()) as { features: Record<string, unknown>; pageBridge?: unknown };
      expect([settings.features.keptPages, settings.pageBridge]).toEqual([undefined, undefined]);
      // As today: an address the app doesn't know is the workspace's page.
      for (const path of ["/kept/frame/x", "/kept/other"]) {
        const answer = await page(origin, path);
        expect([path, answer.status, answer.body.includes('<script type="module"'), answer.policy?.includes("default-src 'self'")]).toEqual([path, 200, true, true]);
      }
      const space = await keptSpace(host, origin, token, api, "off");
      for (const id of [`ox.space.bridge:${space.id}`, "ox.space.data.read", "ox.space.data.write"]) expect((await allow(api, id)).status).toBe(200);
      expect(await readable(api, space)).toBeUndefined();
      const live = await frame(api, space), kept = await frame(api, space, true);
      expect([live.bridge, live.body.includes("oxKept"), /source:"[a-f0-9-]{36}"/.test(kept.body)]).toEqual([null, false, true]);
      const opened = await stream();
      await opened.ready();
      await pageWrite(api, space, "CF-33 written with the gate off");
      await opened.until(sent => sent.some(item => item.event === "library"), "the library change");
      // A permission change is no Library change.
      const services = opened.sent.filter(item => item.event === "services").length;
      expect((await allow(api, `ox.space.bridge:${space.id}`, "ask")).status).toBe(200);
      await opened.until(sent => sent.filter(item => item.event === "services").length > services, "the permission's change");
      expect(opened.sent.filter(item => item.event === "library").map(item => item.data)).toEqual([{ type: "library" }]);
    });
    process.env.OPENOX_KEPT_PAGES = "1";
    await fixture(true, async ({ host, origin, token, api, stream }) => {
      const settings = (await (await api("/api/settings")).json()) as { features: Record<string, unknown>; pageBridge: string };
      expect([settings.features.keptPages, typeof settings.pageBridge === "string" && /^[a-f0-9]{64}$/.test(settings.pageBridge)]).toEqual([true, true]);
      // Any /kept/ address, with a name or without, answers the fixed page under the frame policy, whoever asks.
      for (const path of ["/kept/frame/x", "/kept/other", "/kept/frame/x.html", "/kept/"]) expect([path, await page(origin, path)]).toEqual([path, { status: 200, policy: framePolicy, body: keptPage }]);
      expect(keptPage.includes('<script type="module"')).toBe(false);
      const space = await keptSpace(host, origin, token, api, "on"), other = await keptSpace(host, origin, token, api, "asking");
      // Nothing allowed yet: each read would ask.
      expect(await readable(api, space)).toEqual([]);
      for (const id of [`ox.space.bridge:${space.id}`, "ox.space.data.read", "ox.space.data.write"]) expect((await allow(api, id)).status).toBe(200);
      // The slot with a current grant; not the one whose reads are refused (its data file gone), nor another Space's whose bridge still asks.
      expect([await readable(api, space), await readable(api, other)]).toEqual([["notes"], []]);
      // Data reads asking, or blocked: none.
      for (const policy of ["ask", "block"] as const) {
        expect((await allow(api, "ox.space.data.read", policy)).status).toBe(200);
        expect([policy, await readable(api, space)]).toEqual([policy, []]);
      }
      expect((await allow(api, "ox.space.data.read")).status).toBe(200);
      // The Space's bridge blocked: none.
      expect((await allow(api, `ox.space.bridge:${space.id}`, "block")).status).toBe(200);
      expect(await readable(api, space)).toEqual([]);
      expect((await allow(api, `ox.space.bridge:${space.id}`)).status).toBe(200);
      // A second Space on the same page makes the page's data reads ambiguous (the Host refuses them): none, for either.
      const twin = await fetch(`${origin}/api/spaces`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ name: "CF-33 twin", entryPath: space.entry }) });
      expect(twin.status).toBe(201);
      const second = (await twin.json() as { space: Seeded }).space;
      expect((await allow(api, `ox.space.bridge:${second.id}`)).status).toBe(200);
      expect([await readable(api, space), await readable(api, { ...second, entry: space.entry })]).toEqual([[], []]);
      expect((await api(`/api/spaces/${second.id}`, "DELETE", { expectedRevision: second.revision })).status).toBe(200);
      expect(await readable(api, space)).toEqual(["notes"]);
      // Every frame's answer says its bridge's version (as the settings do) and has the top-level mode; the copy's has no opening, the live frame's has one.
      const live = await frame(api, space), kept = await frame(api, space, true);
      expect([live.bridge, kept.bridge, live.policy, kept.policy]).toEqual([settings.pageBridge, settings.pageBridge, framePolicy, framePolicy]);
      expect([live.body.includes("oxKept"), kept.body.includes("oxKept"), /source:"[a-f0-9-]{36}"/.test(live.body), kept.body.includes("source:null")]).toEqual([true, true, true, true]);
      expect(/source:"[a-f0-9-]{36}"/.test(kept.body)).toBe(false);
      // A data write from its page: a library change naming the Space, and one naming each other Space granted a slot on the same data file (here one with
      // its own page), each numbered under its own key; a library change from anything else names none.
      await host.profile.writeFile("artifacts/cf33-sharing.html", "<!doctype html><title>CF-33 sharing</title>");
      const made = await fetch(`${origin}/api/spaces`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ name: "CF-33 sharing", entryPath: "artifacts/cf33-sharing.html" }) });
      expect(made.status).toBe(201);
      const sharing = (await made.json() as { space: Seeded }).space;
      const sharingCode = (await (await api(`/api/spaces/${sharing.id}/resources`)).json() as { entry: { sha256: string } }).entry.sha256;
      const notesFile = (await (await api(`/api/library?category=documents&q=${encodeURIComponent("cf33-on-notes")}`)).json() as { items: { id: string; path: string; sha256: string }[] })
        .items.find(item => item.path === "artifacts/cf33-on-notes.json")!;
      expect((await api(`/api/spaces/${sharing.id}/data/notes`, "PUT", { expectedRevision: sharing.revision, fileId: notesFile.id, sourceRevision: notesFile.sha256,
        entrySha256: sharingCode, access: "read", confirm: true })).status).toBe(200);
      const opened = await stream(), start = (await opened.ready()).feed as { log: string; seq: number };
      await pageWrite(api, space, "CF-33 written from the page");
      await opened.until(sent => numbered(sent).filter(item => item.event === "library").length === 2, "the data write's changes");
      expect(opened.sent.filter(item => item.event === "library").map(item => item.data)).toEqual([{ type: "library", space: space.id }, { type: "library", space: sharing.id }]);
      expect((await api(`/api/files/content?path=${encodeURIComponent("artifacts/cf33-other.md")}`, "PUT", "CF-33: another file")).status).toBe(201);
      await opened.until(sent => sent.filter(item => item.event === "library").length === 3, "the file's change");
      expect(opened.sent.filter(item => item.event === "library").at(-1)!.data).toEqual({ type: "library" });
      const changes = await (await api(`/api/changes?since=${start.log}.${start.seq}`)).json() as { changed: [string, number][] };
      expect(changes.changed.map(([key]) => key).filter(key => key.startsWith("library"))).toEqual([`library:${space.id}`, `library:${sharing.id}`, "library"]);
      // A permission that decides what pages read without a card: the Space's bridge, a library change naming it; Space data reads, the default and the
      // Host's own source, one naming none; another permission, none.
      const libraries = () => opened.sent.filter(item => item.event === "library").map(item => item.data);
      const after = async (id: string, scope: "action" | "default" | "source", policy: "allow" | "ask" | null, what: string) => {
        const services = opened.sent.filter(item => item.event === "services").length;
        expect((await api("/api/permissions", "PUT", { scope, id, policy })).status).toBe(200);
        await opened.until(sent => sent.filter(item => item.event === "services").length > services, what);
        await Bun.sleep(200);
      };
      const before = libraries().length;
      await after(`ox.space.bridge:${space.id}`, "action", "ask", "the bridge's change");
      await after("ox.space.data.read", "action", "ask", "the data reads' change");
      await after("", "default", "allow", "the default's change");
      await after("ox", "source", "ask", "the source's change");
      await after("ox.web.search", "action", "ask", "another permission's change");
      expect(libraries().slice(before)).toEqual([{ type: "library", space: space.id }, { type: "library" }, { type: "library" }, { type: "library" }]);
    });
  } finally { for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test("Change feed CF-05 (decision 0105, 2a) what changed more than 30 days ago is dropped and the floor rises past it, so a number from then reads everything and one from today hears today's changes", async () => {
  const data = await mkdtemp(join(tmpdir(), "ox-change-feed-"));
  try {
    const file = join(data, "change-log.json"), day = 24 * 60 * 60 * 1_000;
    let now = Date.UTC(2026, 10, 1);
    const log = await ChangeLog.open(file, "profile", () => {}, () => now);
    log.record("goals");
    log.record("conversation:3");
    const old = log.current;
    log.record("conversation:3");
    now += 31 * day;
    log.record("settings");
    const today = log.current;
    log.record("library");
    expect(log.since(old.log, old.seq - 2)).toEqual({ log: old.log, seq: today.seq + 1, reload: true });
    expect(log.since(old.log, old.seq)).toEqual({ log: old.log, seq: today.seq + 1, reload: true });
    expect(log.since(today.log, today.seq - 1)).toEqual({ log: today.log, seq: today.seq + 1, changed: [["settings", today.seq], ["library", today.seq + 1]] });
    await log.close();
    // Kept across a clean restart: the floor and today's entries.
    const again = await ChangeLog.open(file, "profile", () => {}, () => now);
    expect(again.since(today.log, today.seq)).toEqual({ log: today.log, seq: today.seq + 1, changed: [["library", today.seq + 1]] });
    expect(again.since(old.log, old.seq).hasOwnProperty("reload")).toBe(true);
    await again.close();
    // Another Profile's log means nothing here.
    const other = await ChangeLog.open(file, "another profile", () => {}, () => now);
    expect(other.current.log).not.toBe(today.log);
    await other.close();
  } finally { await rm(data, { recursive: true, force: true }); }
});

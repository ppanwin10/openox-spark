import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Host } from "../../../../../apps/linux/src/host";
import { compressedReply, startServer } from "../../../../../apps/linux/src/server";
import { json } from "../../../../../apps/linux/src/http";

// Decision 0105, step 1, slice 1a (FO-01…FO-06): with OPENOX_FAST_OPEN the Host compresses the app's files and its JSON replies for a device that accepts
// it, and the page's chat view leaves out the messages list the page never reads. With the gate off nothing changes.
const keys = ["OPENOX_FAST_OPEN", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_OFFLINE_COPY", "OPENOX_CLIENT_REFRESH"] as const;
const saved = keys.map(key => [key, process.env[key]] as const);
afterAll(() => saved.forEach(([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; }));

type View = { busy: boolean; error?: string | null; messages?: { role: string }[]; blocks: unknown[] } & Record<string, unknown>;
type Fixture = {
  origin: string;
  token: string;
  /** A request as a device makes it, its body left as sent (not decompressed). */
  raw(path: string, headers?: Record<string, string>): Promise<{ status: number; headers: Headers; body: Uint8Array }>;
  api(path: string, method?: string, body?: unknown): Promise<Response>;
  /** A chat with `turns` requests, each answered with a long reply. */
  chat(turns: number): Promise<number>;
};
async function fixture(on: boolean, work: (fixture: Fixture) => Promise<void>) {
  for (const key of keys) process.env[key] = "1";
  if (!on) delete process.env.OPENOX_FAST_OPEN;
  const data = await mkdtemp(join(tmpdir(), "ox-fast-open-"));
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[] };
    const turn = body.messages.filter(message => message.role === "user").length;
    const content = `Reply ${turn}. ${"This answer is long enough to show what a chat's view weighs when it is sent to a phone. ".repeat(12)}`;
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", content }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const host = await Host.open({ data, hostID: "Fast open fixture", version: "fixture", quiet: true });
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const raw = async (path: string, headers: Record<string, string> = {}) => {
      const response = await fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${token}`, "accept-encoding": "identity", ...headers }, decompress: false } as RequestInit);
      return { status: response.status, headers: response.headers, body: new Uint8Array(await response.arrayBuffer()) };
    };
    const chat = async (turns: number) => {
      const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
      for (let turn = 1; turn <= turns; turn++) {
        expect((await api(`/api/conversations/${id}/messages`, "POST", { text: `Question ${turn}`, requestId: crypto.randomUUID() })).status).toBe(202);
        for (const deadline = Date.now() + 30_000; ; await Bun.sleep(30)) {
          const view = await (await api(`/api/conversations/${id}`)).json() as View;
          if (!view.busy && view.messages?.at(-1)?.role === "assistant" && view.messages.filter(message => message.role === "user").length === turn) break;
          if (view.error) throw new Error(view.error);
          if (Date.now() > deadline) throw new Error("The chat turn did not finish");
        }
      }
      return id;
    };
    await work({ origin, token, raw, api, chat });
  } finally {
    server.stop(true);
    model.stop(true);
    await host.close();
    await rm(data, { recursive: true, force: true });
  }
}

const text = (body: Uint8Array) => new TextDecoder().decode(body);
const decoded = (encoding: string | null, body: Uint8Array) => encoding === "br" ? new Uint8Array(brotliDecompressSync(body)) : encoding === "gzip" ? new Uint8Array(gunzipSync(body)) : body;
/** The page's own script and styles, as its page names them. */
async function files(raw: Fixture["raw"]) {
  const page = text((await raw("/")).body);
  const script = /<script[^>]+src="\.?(\/[^"]+\.js)"/.exec(page)?.[1], styles = /<link rel="stylesheet"[^>]+href="\.?(\/[^"]+\.css)"/.exec(page)?.[1];
  expect(script && styles).toBeTruthy();
  return { script: script!, styles: styles! };
}
const all = "br, gzip, deflate";

test("Fast open FO-01 (decision 0105) without OPENOX_FAST_OPEN nothing is compressed, every chat view keeps its messages, and pages aren't told", async () => {
  await fixture(false, async ({ raw, api, chat }) => {
    const { script, styles } = await files(raw);
    for (const path of ["/", script, styles, "/offline.html"]) {
      const reply = await raw(path, { "accept-encoding": all });
      expect([path, reply.status, reply.headers.get("content-encoding")]).toEqual([path, 200, null]);
    }
    const id = await chat(3);
    for (const headers of [{ "accept-encoding": all }, { "accept-encoding": all, "x-openox-view": "page" }] as Record<string, string>[]) {
      const reply = await raw(`/api/conversations/${id}`, headers);
      expect(reply.headers.get("content-encoding")).toBeNull();
      expect((JSON.parse(text(reply.body)) as View).messages?.length).toBe(6);
    }
    const settings = await (await api("/api/settings")).json() as { features?: Record<string, unknown> };
    expect(settings.features).toBeDefined();
    expect(settings.features!.fastOpen).toBeUndefined();
  });
}, 60_000);

test("Fast open FO-02 (decision 0105) the app's files go as Brotli or gzip, whichever the device accepts, and decode to exactly the same file", async () => {
  await fixture(true, async ({ raw, api }) => {
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.fastOpen).toBe(true);
    const { script, styles } = await files(raw);
    for (const path of ["/", script, styles, "/icon.svg", "/manifest.webmanifest", "/offline.html"]) {
      const plain = await raw(path);
      expect([path, plain.status, plain.headers.get("content-encoding")]).toEqual([path, 200, null]);
      // Brotli asked again last: the kept copies are kept by encoding.
      for (const [accept, expected] of [[all, "br"], ["gzip, deflate", "gzip"], ["br;q=0, gzip", "gzip"], ["identity", null], ["", null], [all, "br"]] as const) {
        const reply = await raw(path, { "accept-encoding": accept });
        expect([path, accept, reply.headers.get("content-encoding")]).toEqual([path, accept, expected]);
        expect(reply.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
        // The same file, the same caching: hashed files a year, the page no-cache, the one-file page no-store.
        expect(reply.headers.get("cache-control")).toBe(plain.headers.get("cache-control"));
        expect(reply.headers.get("content-type")).toBe(plain.headers.get("content-type"));
        const body = decoded(reply.headers.get("content-encoding"), reply.body);
        expect([path, accept, body.length]).toEqual([path, accept, plain.body.length]);
        expect(Buffer.from(body).equals(Buffer.from(plain.body))).toBe(true);
        if (expected) expect(reply.body.length).toBeLessThan(plain.body.length);
      }
    }
  });
}, 60_000);

test("Fast open FO-03 (decision 0105) JSON replies of 1 KB or more are compressed and decode to the same reply; small ones, live streams, files, pictures and encoded replies stay as they are", async () => {
  await fixture(true, async ({ origin, token, raw, api, chat }) => {
    const id = await chat(2);
    const plain = await raw(`/api/conversations/${id}`), reply = await raw(`/api/conversations/${id}`, { "accept-encoding": all });
    expect(plain.body.length).toBeGreaterThan(1024);
    expect(reply.headers.get("content-encoding")).toBe("br");
    expect(reply.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(text(decoded("br", reply.body)))).toEqual(JSON.parse(text(plain.body)));
    const gzip = await raw(`/api/conversations/${id}`, { "accept-encoding": "gzip" });
    expect(gzip.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(text(decoded("gzip", gzip.body)))).toEqual(JSON.parse(text(plain.body)));
    // Under 1 KB: as it is.
    const small = await raw("/api/session", { "accept-encoding": all });
    expect(small.body.length).toBeLessThan(1024);
    expect(small.headers.get("content-encoding")).toBeNull();
    // A file that happens to be JSON is a file: streamed as it is, with its length and its ranges.
    const document = JSON.stringify({ rows: Array.from({ length: 200 }, (_, row) => ({ row, note: "A user's own JSON file, sent as it is." })) });
    expect((await api("/api/files/content?path=fo03-data.json", "PUT", JSON.parse(document))).status).toBe(201);
    const size = (await raw("/api/files/content?path=fo03-data.json")).body.length;
    expect(size).toBeGreaterThan(1024);
    for (const query of ["", "&download=1"]) {
      const reply = await raw(`/api/files/content?path=fo03-data.json${query}`, { "accept-encoding": all });
      expect([query, reply.status, reply.headers.get("content-encoding"), reply.headers.get("content-length"), reply.body.length]).toEqual([query, 200, null, String(size), size]);
    }
    const part = await raw("/api/files/content?path=fo03-data.json", { "accept-encoding": all, range: "bytes=0-99" });
    expect([part.status, part.headers.get("content-encoding"), part.headers.get("content-length"), part.headers.get("content-range"), part.body.length])
      .toEqual([206, null, "100", `bytes 0-99/${size}`, 100]);
    // The live stream: as it is, and its first event at once.
    const started = Date.now(), events = await fetch(`${origin}/api/events?tab=fo03&visible=0`,
      { headers: { authorization: `Bearer ${token}`, "accept-encoding": all }, decompress: false } as RequestInit);
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    expect(events.headers.get("content-encoding")).toBeNull();
    const reader = events.body!.getReader();
    let first = "";
    while (!first.includes("event: ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      first += new TextDecoder().decode(value);
    }
    expect(first).toContain("event: ready");
    expect(Date.now() - started).toBeLessThan(1_000);
    await reader.cancel();
  });
}, 60_000);

test("Fast open FO-03b (decision 0105) what is never compressed: other streams, files and pictures, an encoded reply, HEAD and empty replies; a cookie and the status are kept", async () => {
  const big = JSON.stringify({ text: "This reply is long enough to be worth compressing. ".repeat(80) });
  const request = (accept = all, method = "GET") => new Request("http://127.0.0.1/api/fixture", { method, headers: { "accept-encoding": accept } });
  for (const type of ["application/x-ndjson; charset=utf-8", "text/event-stream", "image/png", "image/jpeg", "application/octet-stream", "application/zip", "video/mp4", "text/plain; charset=utf-8"]) {
    const reply = await compressedReply(request(), new Response(big, { headers: { "content-type": type } }));
    expect([type, reply.headers.get("content-encoding")]).toEqual([type, null]);
    expect(await reply.text()).toBe(big);
  }
  // Even a reply built as JSON stays as it is when it says it's already encoded, or another type.
  const encoded = json(JSON.parse(big), { headers: { "content-encoding": "gzip" } });
  expect(await compressedReply(request(), encoded)).toBe(encoded);
  const lines = json(JSON.parse(big), { headers: { "content-type": "application/x-ndjson; charset=utf-8" } });
  expect(await compressedReply(request(), lines)).toBe(lines);
  // A JSON reply the Host didn't build as one (a file that happens to be JSON) is never compressed.
  const file = Response.json(JSON.parse(big));
  expect(await compressedReply(request(), file)).toBe(file);
  const head = json(JSON.parse(big));
  expect((await compressedReply(request(all, "HEAD"), head)).headers.get("content-encoding")).toBeNull();
  const empty = new Response(null, { status: 204 });
  expect((await compressedReply(request(), empty)).status).toBe(204);
  expect((await compressedReply(request(), empty)).headers.get("content-encoding")).toBeNull();
  const created = json(JSON.parse(big), { status: 201, headers: { "set-cookie": "ox_device=fixture; Path=/; HttpOnly; SameSite=Strict", "cache-control": "no-store" } });
  const reply = await compressedReply(request(), created);
  expect([reply.status, reply.headers.get("content-encoding"), reply.headers.get("set-cookie"), reply.headers.get("cache-control")])
    .toEqual([201, "br", "ox_device=fixture; Path=/; HttpOnly; SameSite=Strict", "no-store"]);
  expect(reply.headers.get("content-length")).toBeNull();
  expect(JSON.parse(new TextDecoder().decode(brotliDecompressSync(new Uint8Array(await reply.arrayBuffer()))))).toEqual(JSON.parse(big));
  // A device that accepts neither gets the reply as it is.
  const reply2 = json(JSON.parse(big));
  expect(await compressedReply(request("identity"), reply2)).toBe(reply2);
});

test("Fast open FO-04 (decision 0105) the page's chat view leaves out the messages list and nothing else; other callers get the whole view", async () => {
  await fixture(true, async ({ raw, chat }) => {
    const id = await chat(3);
    const whole = JSON.parse(text((await raw(`/api/conversations/${id}`)).body)) as View;
    const page = JSON.parse(text((await raw(`/api/conversations/${id}`, { "x-openox-view": "page" })).body)) as View;
    expect(whole.messages?.length).toBe(6);
    expect("messages" in page).toBe(false);
    const { messages: _, ...rest } = whole;
    expect(page).toEqual(rest);
    expect(page.blocks.length).toBeGreaterThanOrEqual(6);
    // Any other value of the header is ignored.
    expect((JSON.parse(text((await raw(`/api/conversations/${id}`, { "x-openox-view": "full" })).body)) as View).messages?.length).toBe(6);
  });
}, 90_000);

test("Fast open FO-06 (decision 0105) opening a long chat sends at least 60% less with the gate", async () => {
  const sent: Record<string, number> = {};
  for (const on of [false, true]) {
    await fixture(on, async ({ raw, chat }) => {
      const id = await chat(12);
      const { script, styles } = await files(raw);
      let bytes = 0;
      for (const [path, headers] of [["/", {}], [script, {}], [styles, {}], [`/api/conversations/${id}`, on ? { "x-openox-view": "page" } : {}]] as const) {
        bytes += (await raw(path, { "accept-encoding": all, ...headers })).body.length;
      }
      sent[on ? "on" : "off"] = bytes;
    });
  }
  expect(sent.on!).toBeLessThan(sent.off! * 0.4);
}, 180_000);

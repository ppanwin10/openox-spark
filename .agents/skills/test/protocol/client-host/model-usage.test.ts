import { expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zipDecode } from "../../../../../apps/linux/src/vm/skills-package";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions, usageChunk, type Reported } from "./fixtures/provider-fakes";

// Decision 0090, slice B (the Host's usage ledger, MC-07–MC-14): isolated Hosts in one process, fake model servers on loopback that report the usage they are told to and remember
// every request, so each count is checked against what the server itself reported. No browser, no real provider.
const on = { OPENOX_MODEL_USAGE: "1" };
const alone = { browser: false, name: "usage" };
type Served = { model: string; reported?: Reported };
type Counts = { replies: number; unreported: number; input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number };
const empty = (): Counts => ({ replies: 0, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });

const server = (models: string[], report: (model: string, nth: number) => Reported | undefined, mode: { refuse?: boolean; stall?: boolean } = {}) => {
  const served: Served[] = [];
  const instance = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/models")) return Response.json({ object: "list", data: models.map(id => ({ id, object: "model" })) });
    if (!path.endsWith("/chat/completions")) return new Response("Not found", { status: 404 });
    const { model } = await request.json() as { model: string };
    if (mode.refuse) return new Response("refused", { status: 401 });
    const reported = report(model, served.length);
    served.push({ model, ...reported ? { reported } : {} });
    // A stalled reply has said what it used and then goes quiet until the Host stops it.
    if (mode.stall) return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(chunk({ role: "assistant", content: "Working" }) + (reported ? usageChunk(reported) : "")));
    } }), { headers: { "content-type": "text/event-stream" } });
    return completions("Hello", reported);
  } });
  return { port: instance.port!, served, mode, stop: () => instance.stop(true) };
};

const pair = async (f: Fixture, port: number, name: string) => (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${port}/v1`, name })).paired.id as string;
const chat = async (f: Fixture, provider: string, modelId: string) => (await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider, modelId } })).id;
const idle = (f: Fixture, id: number) => f.until(() => f.json<any>(`/api/conversations/${id}`), view => !view.busy);
const say = async (f: Fixture, provider: string, modelId: string, text = "hello") => {
  const id = await chat(f, provider, modelId);
  await f.json(`/api/conversations/${id}/messages`, "POST", { text });
  await idle(f, id);
  return id;
};
const usage = (f: Fixture, period = "all") => f.json<any>(`/api/settings/usage?period=${period}`);
const rowOf = (payload: any, provider: string, model: string): Counts => {
  const found = payload.connections.find((item: any) => item.id === provider)?.models.find((item: any) => item.id === model);
  return Object.fromEntries(Object.keys(empty()).map(name => [name, found?.[name] ?? 0])) as Counts;
};

/** What a model's rows must say, from what the server reported: tokens only where it reported some, else one more reply that did not report. */
const expected = (served: Served[], model: string): Counts => {
  const total = empty();
  for (const item of served.filter(entry => entry.model === model)) {
    const cached = item.reported?.prompt_tokens_details?.cached_tokens ?? 0, input = Math.max(0, (item.reported?.prompt_tokens ?? 0) - cached), output = item.reported?.completion_tokens ?? 0;
    total.replies++;
    if (input + output + cached === 0) { total.unreported++; continue; }
    total.input += input; total.output += output; total.cacheRead += cached; total.reasoning += item.reported?.completion_tokens_details?.reasoning_tokens ?? 0;
  }
  return total;
};
/** Waits for the Host to have counted everything the server served (a title or a summary may follow a reply), then returns the counts. */
const settled = (f: Fixture, provider: string, models: string[], served: Served[]) => f.until(() => usage(f), payload => models.every(model => rowOf(payload, provider, model).replies === expected(served, model).replies));

test("MC-12 with the gate off there is no route, no file and no counting; turned on, counting starts then and says so", async () => {
  const s = server(["alpha-1"], () => ({ prompt_tokens: 100, completion_tokens: 20 }));
  try {
    await fixture(async f => {
      const provider = await pair(f, s.port, "Alpha");
      expect((await f.json<any>("/api/settings")).modelUsage).toBeUndefined();
      expect((await f.api("/api/settings/usage")).status).toBe(404);
      expect((await f.api("/api/settings/usage", "DELETE")).status).toBe(404);
      await say(f, provider, "alpha-1");
      expect(s.served.length).toBeGreaterThan(0);
      expect((await readdir(f.host.paths.data)).filter(name => name.startsWith("model-usage"))).toEqual([]);
      const before = Date.now();
      process.env.OPENOX_MODEL_USAGE = "1";
      await f.restart();
      expect((await f.json<any>("/api/settings")).modelUsage).toBe(true);
      const started = await usage(f);
      expect(started.connections).toEqual([]);
      expect(started.since).toBeGreaterThanOrEqual(before);
      const already = s.served.length;
      await say(f, provider, "alpha-1");
      const counted = await settled(f, provider, ["alpha-1"], s.served.slice(already));
      expect(rowOf(counted, provider, "alpha-1")).toEqual(expected(s.served.slice(already), "alpha-1"));
      expect(counted.since).toBe(started.since);
    }, { OPENOX_MODEL_USAGE: "0" }, alone);
  } finally { s.stop(); }
}, 90_000);

test("MC-07 the counts equal what the servers reported, per connection, model and day, from chats and any other request through the Host's Models object", async () => {
  const a = server(["alpha-1", "alpha-2"], (model, nth) => ({ prompt_tokens: 100 + nth, completion_tokens: 20 + nth, prompt_tokens_details: { cached_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: model === "alpha-2" ? 5 : 0 } }));
  const b = server(["beta-1", "beta-2"], (_model, nth) => ({ prompt_tokens: 300 + nth, completion_tokens: 60 + nth }));
  try {
    await fixture(async f => {
      const alpha = await pair(f, a.port, "Alpha"), beta = await pair(f, b.port, "Beta");
      for (const [provider, model] of [[alpha, "alpha-1"], [alpha, "alpha-1"], [alpha, "alpha-2"], [beta, "beta-1"], [beta, "beta-2"], [beta, "beta-2"]] as const) await say(f, provider, model);
      // Any other caller of the Host's Models object (a provider function, a background run) is counted the same way: here a direct request.
      const direct = f.host.providers.models.getModel(beta, "beta-2")!, before = b.served.length;
      await f.host.providers.models.complete(direct, { messages: [{ role: "user", content: "A direct request", timestamp: Date.now() }] });
      expect(b.served.length).toBe(before + 1);
      const alphaCounts = await settled(f, alpha, ["alpha-1", "alpha-2"], a.served), betaCounts = await settled(f, beta, ["beta-1", "beta-2"], b.served);
      for (const model of ["alpha-1", "alpha-2"]) expect(rowOf(alphaCounts, alpha, model)).toEqual(expected(a.served, model));
      for (const model of ["beta-1", "beta-2"]) expect(rowOf(betaCounts, beta, model)).toEqual(expected(b.served, model));
      expect(rowOf(alphaCounts, alpha, "alpha-2").reasoning).toBeGreaterThan(0);
      expect(rowOf(alphaCounts, alpha, "alpha-1").cacheRead).toBeGreaterThan(0);
      // Everything above happened today, so Today and All time agree, and the periods are the Host's days.
      const today = await usage(f, "today");
      expect(rowOf(today, beta, "beta-1")).toEqual(rowOf(betaCounts, beta, "beta-1"));
      expect(today.from).toBe(today.to);
      expect((await usage(f, "week")).from <= today.from).toBe(true);
    }, on, alone);
  } finally { a.stop(); b.stop(); }
}, 120_000);

test("MC-08 a server that reports nothing, or only a total, is counted as a reply that did not report; nothing is estimated", async () => {
  const none = server(["quiet-1"], () => undefined), total = server(["total-1"], () => ({ total_tokens: 70 }));
  try {
    await fixture(async f => {
      const quiet = await pair(f, none.port, "Quiet"), summed = await pair(f, total.port, "Total");
      await say(f, quiet, "quiet-1"); await say(f, summed, "total-1");
      const a = await settled(f, quiet, ["quiet-1"], none.served), b = await settled(f, summed, ["total-1"], total.served);
      for (const [payload, provider, model, served] of [[a, quiet, "quiet-1", none.served], [b, summed, "total-1", total.served]] as const) {
        const row = rowOf(payload, provider, model);
        expect(row.replies).toBe(served.length);
        expect(row.unreported).toBe(served.length);
        expect([row.input, row.output, row.cacheRead, row.cacheWrite, row.reasoning]).toEqual([0, 0, 0, 0, 0]);
      }
    }, on, alone);
  } finally { none.stop(); total.stop(); }
}, 90_000);

test("MC-09 a request is counted once however often the chat is read; a stopped reply counts what it reported; a refused request counts nothing", async () => {
  const s = server(["gamma-1"], () => ({ prompt_tokens: 50, completion_tokens: 10 }));
  try {
    await fixture(async f => {
      const provider = await pair(f, s.port, "Gamma");
      const id = await say(f, provider, "gamma-1");
      const once = await settled(f, provider, ["gamma-1"], s.served);
      for (let read = 0; read < 3; read++) { await f.json(`/api/conversations/${id}`); await f.json("/api/conversations"); }
      expect(rowOf(await usage(f), provider, "gamma-1")).toEqual(rowOf(once, provider, "gamma-1"));
      // The server refuses: the request returned no message, so nothing is counted, and the retry that works adds one.
      const counted = rowOf(once, provider, "gamma-1").replies;
      s.mode.refuse = true;
      await say(f, provider, "gamma-1");
      expect(rowOf(await usage(f), provider, "gamma-1").replies).toBe(counted);
      s.mode.refuse = false;
      await say(f, provider, "gamma-1");
      const retried = await settled(f, provider, ["gamma-1"], s.served);
      expect(rowOf(retried, provider, "gamma-1")).toEqual(expected(s.served, "gamma-1"));
      // A reply that said what it used and was then stopped counts that, once.
      s.mode.stall = true;
      const slow = await chat(f, provider, "gamma-1"), held = s.served.length;
      await f.json(`/api/conversations/${slow}/messages`, "POST", { text: "take your time" });
      await f.until(async () => s.served.length, length => length > held);
      expect((await f.json<any>(`/api/conversations/${slow}/stop`, "POST", {})).wasRunning).toBe(true);
      await idle(f, slow);
      s.mode.stall = false;
      const stopped = await settled(f, provider, ["gamma-1"], s.served);
      expect(rowOf(stopped, provider, "gamma-1")).toEqual(expected(s.served, "gamma-1"));
      expect(rowOf(stopped, provider, "gamma-1").replies).toBe(rowOf(retried, provider, "gamma-1").replies + 1);
    }, on, alone);
  } finally { s.stop(); }
}, 120_000);

test("MC-10 the counts and the start date survive a restart; a write that was killed leaves the earlier counts; an unreadable file is kept aside and counting starts again", async () => {
  const s = server(["delta-1"], () => ({ prompt_tokens: 80, completion_tokens: 12 }));
  try {
    await fixture(async f => {
      const provider = await pair(f, s.port, "Delta");
      await say(f, provider, "delta-1");
      const first = await settled(f, provider, ["delta-1"], s.served);
      await f.restart();
      const kept = await usage(f);
      expect(kept.since).toBe(first.since);
      expect(rowOf(kept, provider, "delta-1")).toEqual(rowOf(first, provider, "delta-1"));
      // A killed write leaves a half-written temporary file beside the intact ledger.
      const file = join(f.host.paths.data, "model-usage.json");
      await writeFile(`${file}.tmp`, '{"format":1,"since":17');
      await f.restart();
      expect(rowOf(await usage(f), provider, "delta-1")).toEqual(rowOf(first, provider, "delta-1"));
      await say(f, provider, "delta-1");
      const more = await settled(f, provider, ["delta-1"], s.served);
      expect(rowOf(more, provider, "delta-1").replies).toBe(s.served.length);
      expect((await readdir(f.host.paths.data)).filter(name => name.startsWith("model-usage")).sort()).toEqual(["model-usage.json"]);
      expect(JSON.parse(await readFile(file, "utf8")).since).toBe(first.since);
      // An unreadable ledger does not stop the Host: it is kept aside and counting starts again.
      await writeFile(file, '{"format":1,"since":');
      await f.restart();
      const fresh = await usage(f);
      expect(fresh.connections).toEqual([]);
      expect(fresh.since).toBeGreaterThan(first.since);
      expect((await readdir(f.host.paths.data)).filter(name => name.startsWith("model-usage"))).toContain("model-usage.json.unreadable");
      const before = s.served.length;
      await say(f, provider, "delta-1");
      expect(rowOf(await settled(f, provider, ["delta-1"], s.served.slice(before)), provider, "delta-1")).toEqual(expected(s.served.slice(before), "delta-1"));
    }, on, alone);
  } finally { s.stop(); }
}, 120_000);

test("MC-11 Clear usage empties the counts and leaves chats alone; Reset the data clears them too, and a count made while Reset waits does not stop it", async () => {
  const s = server(["echo-1"], () => ({ prompt_tokens: 60, completion_tokens: 9 }));
  try {
    await fixture(async f => {
      const provider = await pair(f, s.port, "Echo");
      await say(f, provider, "echo-1");
      const first = await settled(f, provider, ["echo-1"], s.served);
      expect(rowOf(first, provider, "echo-1").replies).toBeGreaterThan(0);
      const chats = (await f.json<any>("/api/conversations")).items.length;
      const cleared = await f.json<any>("/api/settings/usage", "DELETE");
      expect(cleared.connections).toEqual([]);
      expect(cleared.since).toBeGreaterThan(first.since);
      expect((await usage(f)).connections).toEqual([]);
      expect((await f.json<any>("/api/conversations")).items.length).toBe(chats);
      // Counting goes on after Clear, from the new start.
      const before = s.served.length;
      await say(f, provider, "echo-1");
      const again = await settled(f, provider, ["echo-1"], s.served.slice(before));
      expect(rowOf(again, provider, "echo-1")).toEqual(expected(s.served.slice(before), "echo-1"));
      // Reset takes an inventory of the Profile's content; the ledger is not part of it, so a count made after the summary does not make it stale.
      const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
      f.host.usage!.record({ role: "assistant", provider, model: "echo-1", api: "openai-completions", stopReason: "stop", timestamp: Date.now(), content: [],
        usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any);
      const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
        { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
      expect(confirmed.status).toBe(200);
      const afterReset = await usage(f);
      expect(afterReset.connections).toEqual([]);
      expect(afterReset.since).toBeGreaterThan(again.since);
    }, on, alone);
  } finally { s.stop(); }
}, 120_000);

test("MC-13 for a model on this computer the payload has tokens and replies only: no limit, budget, percentage, reset, credit or price", async () => {
  const s = server(["local-1"], () => ({ prompt_tokens: 90, completion_tokens: 30 }));
  try {
    await fixture(async f => {
      const provider = await pair(f, s.port, "Local");
      await say(f, provider, "local-1");
      const payload = await settled(f, provider, ["local-1"], s.served);
      expect(Object.keys(payload).sort()).toEqual(["connections", "from", "period", "reported", "since", "to"]);
      expect(payload.reported).toEqual([]);
      expect(Object.keys(payload.connections[0].models[0]).sort()).toEqual(["cacheRead", "cacheWrite", "id", "input", "output", "reasoning", "replies", "unreported"]);
      expect(JSON.stringify(payload)).not.toMatch(/limit|budget|percent|reset|credit|cost|price|upgrade|quota/i);
    }, on, alone);
  } finally { s.stop(); }
}, 90_000);

test("MC-14 the ledger, the payload, the logs and the export hold no message text, chat ID, key or token, and the export does not include the ledger", async () => {
  const marker = "ZEBRA-QUARTZ-7731", key = "sk-fixture-key-4455";
  const s = server(["foxtrot-1"], () => ({ prompt_tokens: 40, completion_tokens: 8 }));
  try {
    await fixture(async f => {
      expect((await f.api("/api/settings/providers/anthropic/key", "PUT", { key })).status).toBe(200);
      const provider = await pair(f, s.port, "Foxtrot");
      await say(f, provider, "foxtrot-1", `Remember ${marker}`);
      const payload = await settled(f, provider, ["foxtrot-1"], s.served);
      const ledger = await readFile(join(f.host.paths.data, "model-usage.json"), "utf8");
      // The ledger's whole shape: a format, a start, and per day, connection and model the seven counters.
      const parsed = JSON.parse(ledger) as { format: number; since: number; days: Record<string, Record<string, Record<string, Record<string, number>>>> };
      expect(Object.keys(parsed).sort()).toEqual(["days", "format", "since"]);
      for (const [day, connections] of Object.entries(parsed.days)) {
        expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        for (const models of Object.values(connections)) for (const counters of Object.values(models)) expect(Object.keys(counters).sort()).toEqual(["cacheRead", "cacheWrite", "input", "output", "reasoning", "replies", "unreported"]);
      }
      const logs = (await Promise.all((await readdir(f.host.paths.logs)).map(name => readFile(join(f.host.paths.logs, name), "utf8").catch(() => "")))).join("\n");
      for (const text of [ledger, JSON.stringify(payload), logs]) { expect(text).not.toContain(marker); expect(text).not.toContain(key); }
      const exported = await f.api("/api/data-controls/exports", "POST", {});
      expect(exported.status).toBe(200);
      const entries = zipDecode(new Uint8Array(await exported.arrayBuffer()), 134_217_728, 33_554_432, 256);
      expect(entries.some(entry => /usage/i.test(entry.path))).toBe(false);
      // Chats carry pi's own per-message fields; what must be absent is the ledger itself, which begins at its own start time.
      expect(entries.some(entry => new TextDecoder().decode(entry.data).includes(`"since": ${payload.since}`))).toBe(false);
    }, on, alone);
  } finally { s.stop(); }
}, 90_000);

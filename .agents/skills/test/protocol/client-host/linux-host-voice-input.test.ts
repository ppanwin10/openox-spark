import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { voiceInputBackend } from "../../../../../apps/linux/src/vm/voice-input";

const recording = new Uint8Array([26, 69, 223, 163, 1, 2, 3, 4, 5, 6, 7, 8]);

interface Run { api: (path: string, init?: { method?: string; json?: object; body?: BodyInit; type?: string }) => Promise<{ status: number; body: any; text: string }>; host: Host; gemini: { type: string; bytes: number; language?: string }[]; openai: string[]; media: number; chat: number }

async function session(gates: Record<string, string>, setup: { provider: "gemini" | "custom"; media?: boolean; geminiText?: string }, work: (run: Run) => Promise<void>) {
  const data = await mkdtemp(join(tmpdir(), "openox-voice-input-"));
  const media = setup.media ? Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/health") return Response.json({ capabilities: { transcription: { model: "fixture-asr", state: "ready" } } });
    if (path === "/v1/audio/transcriptions") { run.media++; return Response.json({ text: "From the speech service." }); }
    return new Response("missing", { status: 404 });
  } }) : undefined;
  const env: Record<string, string> = { OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_VERTEX_ADC: "0", OPENOX_VOICE_INPUT: "0",
    OPENOX_MEDIA_URL: media ? `http://127.0.0.1:${media.port}` : "http://127.0.0.1:9", OPENOX_MEDIA_TOKEN: "fixture", ...gates };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch, saved = { ...voiceInputBackend };
  const run = { gemini: [], openai: [], media: 0, chat: 0 } as unknown as Run;
  voiceInputBackend.geminiAvailable = async () => true;
  voiceInputBackend.transcribeGemini = async (_context, audio, type, language) => { run.gemini.push({ type, bytes: audio.length, ...(language ? { language } : {}) }); return setup.geminiText ?? "Remind me to call the dentist."; };
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: [{ id: "fixture" }] }) });
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "127.0.0.1") return native(input, init);
      if (url.href === "https://api.openai.com/v1/audio/transcriptions") {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-openai-fixture");
        const form = init?.body as FormData;
        run.openai.push(String(form.get("model")));
        if (form.get("language") !== null) run.openai.push(`language=${String(form.get("language"))}`);
        expect((form.get("file") as File).size).toBe(recording.length);
        return Response.json({ text: "From OpenAI." });
      }
      throw new Error("Unplanned test request: " + url.href);
    }, { preconnect: native.preconnect });
    host = await Host.open({ data, hostID: "Voice input fixture", version: "test", quiet: true });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${server.port}`, { token } = await host.devices.add("Fixture", "cli");
    run.host = host;
    run.api = async (path, init = {}) => {
      const response = await native(base + path, { method: init.method ?? (init.json || init.body ? "POST" : "GET"),
        headers: { authorization: `Bearer ${token}`, "content-type": init.json ? "application/json" : init.type ?? "application/octet-stream" },
        ...(init.json ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body } : {}) });
      const text = await response.text();
      let body: unknown; try { body = JSON.parse(text); } catch { body = undefined; }
      return { status: response.status, body, text };
    };
    if (setup.provider === "gemini") await host.providers.setKey("google", "gemini-fixture-key");
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    const choice = setup.provider === "gemini" ? { provider: "google", modelId: "gemini-2.5-flash" } : { provider: "custom", modelId: "fixture" };
    run.chat = (await run.api("/api/conversations", { json: { model: choice } })).body.id;
    await work(run);
  } finally {
    Object.assign(voiceInputBackend, saved);
    server?.stop(true); await host?.close(); model.stop(true); media?.stop(true); globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const transcribe = (run: Run, type = "audio/webm;codecs=opus", language = "") => run.api(`/api/media/transcriptions?conversation=${run.chat}${language ? `&language=${language}` : ""}`, { body: recording, type });

test("VI-01: a chat on Gemini transcribes with Gemini; Chinese comes back without spaces between characters", async () => {
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "gemini", geminiText: "明天 上午 9 点 提醒 我 给 牙医 打 电话 。 Call Dr. Lee" }, async run => {
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).body).toMatchObject({ engine: "gemini" });
    const result = await transcribe(run, "audio/webm;codecs=opus", "zh-Hans");
    expect(result.status).toBe(200);
    expect(result.body.text).toBe("明天上午9点提醒我给牙医打电话。 Call Dr. Lee");
    expect(run.gemini).toEqual([{ type: "audio/webm", bytes: recording.length, language: "zh-Hans" }]);
  });
}, 60_000);

test("VI-01b: formatting a model adds (quote marks, bold, code fences) is removed from the transcript", async () => {
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "gemini", geminiText: "```\n>**Remind me to call the *dentist* tomorrow.**\n```" }, async run => {
    expect((await transcribe(run)).body.text).toBe("Remind me to call the dentist tomorrow.");
  });
}, 60_000);

test("VI-09: a silent recording that a model answers with only a timestamp comes back empty", async () => {
  for (const said of ["00:00", " 00:00:00.000 ", "[00:00]", "..."]) await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "gemini", geminiText: said }, async run => {
    expect((await transcribe(run)).body.text).toBe("");
  });
}, 60_000);

test("VI-02: with OpenAI chosen, OpenAI transcribes and its key stays on the Host", async () => {
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "custom" }, async run => {
    await run.host.providers.setKey("openai", "sk-openai-fixture");
    const saved = await run.api("/api/voice-input", { method: "PUT", json: { engine: "openai" } });
    expect(saved.body).toMatchObject({ engine: "openai" });
    expect(saved.text).not.toContain("sk-openai-fixture");
    // The app's language is the UI's, not what was spoken, so OpenAI isn't told to expect it.
    const result = await transcribe(run, undefined, "en");
    expect(result.body.text).toBe("From OpenAI.");
    expect(run.openai).toEqual(["gpt-4o-mini-transcribe"]);
    expect(run.gemini).toEqual([]);
  });
}, 60_000);

test("VI-03/04: Automatic with a custom chat model never uses Gemini; it uses the speech service, else asks the owner to choose (the device's recognition may send audio to Apple or Google, so only when chosen)", async () => {
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "custom" }, async run => {
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).body).toMatchObject({ engine: "none", reason: "unset" });
    const refused = await transcribe(run);
    expect(refused.status).toBe(409);
    expect(run.gemini).toEqual([]);
    const health = (await run.api("/api/media")).body;
    expect(health.dictation).toBe(true);
    expect((await run.api("/api/voice-input", { method: "PUT", json: { engine: "browser" } })).body).toMatchObject({ engine: "browser" });
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).body).toMatchObject({ engine: "browser" });
  });
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "custom", media: true }, async run => {
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).body).toMatchObject({ engine: "media" });
    expect((await transcribe(run)).body.text).toBe("From the speech service.");
    expect(run.media).toBe(1);
    expect(run.gemini).toEqual([]);
  });
}, 60_000);

test("VT-26 Automatic never uploads to an available provider, including from old clients or after a preference change", async () => {
  await session({ OPENOX_VOICE_INPUT: "1", OPENOX_LOCAL_SPEECH: "1" }, { provider: "gemini", media: true }, async run => {
    const route = `/api/media/dictation?conversation=${run.chat}`;
    expect((await run.api(route)).body.engine).toBe("none");
    expect((await run.api(`${route}&version=2`)).body.engine).toBe("auto");
    expect((await transcribe(run)).status).toBe(409);
    const send = () => run.api(`/api/media/transcriptions?conversation=${run.chat}&engine=gemini`, { body: recording, type: "audio/webm" });
    await run.api("/api/voice-input", { method: "PUT", json: { engine: "gemini" } });
    expect((await run.api(`${route}&version=2`)).body.engine).toBe("gemini");
    await run.api("/api/voice-input", { method: "PUT", json: { engine: "media" } });
    expect((await send()).status).toBe(409);
    await run.api("/api/voice-input", { method: "PUT", json: { engine: "auto" } });
    expect((await send()).status).toBe(409);
    expect(run.gemini).toEqual([]);
    expect(run.media).toBe(0);
    await run.api("/api/voice-input", { method: "PUT", json: { engine: "gemini" } });
    expect((await send()).body.text).toBe("Remind me to call the dentist.");
    expect(run.gemini).toHaveLength(1);
  });
}, 60_000);

test("VI-05: without the gate voice input is unchanged (speech service only)", async () => {
  await session({}, { provider: "gemini" }, async run => {
    expect((await transcribe(run)).status).toBe(503);
    expect(run.gemini).toEqual([]);
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).status).toBe(404);
    expect((await run.api("/api/voice-input")).status).toBe(404);
    expect((await run.api("/api/media")).body.dictation).toBeUndefined();
  });
}, 60_000);

test("VI-11: an engine the owner chose that isn't available is reported, never swapped for another", async () => {
  await session({ OPENOX_VOICE_INPUT: "1" }, { provider: "gemini" }, async run => {
    expect((await run.api("/api/voice-input", { method: "PUT", json: { engine: "openai" } })).body).toMatchObject({ engine: "openai" });
    expect((await run.api(`/api/media/dictation?conversation=${run.chat}`)).body).toMatchObject({ engine: "none", reason: "unavailable" });
    expect((await transcribe(run)).status).toBe(409);
    expect(run.gemini).toEqual([]);
    expect(run.openai).toEqual([]);
  });
}, 60_000);

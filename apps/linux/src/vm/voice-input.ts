import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OxError } from "@openox/agent/linux";
import { localSpeechEnabled, readJSON, voiceInputEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import type { MediaClient } from "../media";
import type { VMContext } from "./context";
import { geminiClient } from "./web-search";

export type VoiceEngine = "gemini" | "openai" | "media" | "browser";
type Choice = VoiceEngine | "auto";
const engines: VoiceEngine[] = ["gemini", "openai", "media", "browser"];
const providerEngines: Record<string, VoiceEngine> = { google: "gemini", "google-vertex": "gemini", openai: "openai" };
const instruction = "Transcribe this recording exactly as spoken, in the language spoken. Write Chinese and Japanese without spaces between characters. Return only the transcript as plain text with no formatting, quotes or labels, or nothing if no one speaks.";

/** Gemini transcription on this Host's own Gemini access. Tests replace these. */
export const voiceInputBackend = {
  model: () => process.env.OPENOX_VOICE_INPUT_GEMINI_MODEL || "gemini-3.5-flash-lite",
  async geminiAvailable(context: VMContext) { return !!await context.providers.googleAccess(); },
  async transcribeGemini(context: VMContext, audio: Uint8Array, type: string, language?: string, signal?: AbortSignal) {
    const ai = await geminiClient(context, "Voice input");
    const response = await ai.models.generateContent({ model: voiceInputBackend.model(),
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: type, data: Buffer.from(audio).toString("base64") } }, { text: instruction + languageHint(language) }] }],
      config: { thinkingConfig: { thinkingBudget: 0 }, ...(signal ? { abortSignal: signal } : {}) } });
    return response.text ?? "";
  },
};

const languageNames: Record<string, string> = { en: "English", zh: "Simplified Chinese", "zh-hans": "Simplified Chinese", "zh-cn": "Simplified Chinese", "zh-hant": "Traditional Chinese", "zh-tw": "Traditional Chinese", "zh-hk": "Traditional Chinese", ja: "Japanese" };
// The app's language: a hint for script and spelling, not a guess about what the speaker said.
const languageHint = (language?: string) => {
  const name = language ? languageNames[language.toLowerCase()] ?? languageNames[language.toLowerCase().split("-")[0]!] : undefined;
  return name ? ` The speaker's app is set to ${name}.${name.includes("Chinese") ? ` If they speak Chinese, use ${name.startsWith("Traditional") ? "traditional" : "simplified"} characters.` : ""}` : "";
};
const cjk = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
const spaced = new RegExp(`(?<=[${cjk}])\\s+(?=[${cjk}\\d，。！？、；：）」』])|(?<=[\\d（「『])\\s+(?=[${cjk}])`, "gu");
/** Models sometimes space out Chinese words; written Chinese has none. */
// Models sometimes wrap a transcript in Markdown; dictated text is plain.
const unformat = (text: string) => text.replace(/^```[a-z]*\s*|\s*```$/gi, "").split("\n").map(line => line.replace(/^\s*(?:>\s*)+/, "")).join("\n")
  .replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, "$1");
// Asked about silence, models sometimes answer with a timestamp ("00:00") or dots; that isn't speech.
const nothingSaid = /^[\s\d:.,;\-–—()[\]…]*$/;
export const tidyTranscript = (text: string) => { const tidy = unformat(text.trim()).trim().replace(spaced, ""); return nothingSaid.test(tidy) ? "" : tidy; };
const baseType = (type: string) => { const value = type.split(";", 1)[0]!.trim().toLowerCase(); return value === "audio/x-m4a" || value === "audio/m4a" ? "audio/mp4" : value || "audio/webm"; };

export function voiceInput(context: VMContext, media: MediaClient) {
  const file = join(context.paths.state, "voice-input.json");
  const load = async (): Promise<{ engine?: Choice }> => {
    if (localSpeechEnabled()) return readJSON(file, { engine: "auto" as const });
    try { return JSON.parse(await readFile(file, "utf8")); } catch { return {}; }
  };
  const ready = async (): Promise<Record<VoiceEngine, boolean>> => {
    const health = await media.health();
    return { gemini: await voiceInputBackend.geminiAvailable(context), openai: !!await context.providers.apiKey("openai"),
      media: health.reachable && health.capabilities.some(item => item.id === "transcription" && item.state !== "not_installed"), browser: true };
  };
  // Automatic: the chat model's own provider (it already has this chat), else the OpenOx speech service; never another AI provider unasked.
  // The device's own recognition (which may send audio to Apple or Google) is used only when the owner chooses it, and a chosen engine that isn't available is reported, not swapped.
  const choose = async (conversation: number | undefined): Promise<{ engine: Choice } | { engine: "none"; reason: "unavailable" | "unset" }> => {
    const settings = await load();
    if (localSpeechEnabled()) {
      if (settings.engine === "auto") return { engine: "auto" };
      if (!settings.engine || !engines.includes(settings.engine)) return { engine: "none", reason: "unavailable" };
    }
    const available = await ready();
    if (settings.engine && settings.engine !== "auto") return available[settings.engine] ? { engine: settings.engine } : { engine: "none", reason: "unavailable" };
    const choice = conversation !== undefined ? await context.profile().modelChoice(conversation).catch(() => undefined) : undefined;
    const own = providerEngines[(choice ?? context.defaultModel())?.provider ?? ""];
    if (own && available[own]) return { engine: own };
    return available.media ? { engine: "media" } : { engine: "none", reason: "unset" };
  };
  const conversationOf = (url: URL) => { const id = Number(url.searchParams.get("conversation")); return Number.isInteger(id) && id > 0 ? id : undefined; };
  return {
    enabled: voiceInputEnabled(),
    engine: async (url: URL) => {
      const choice = await choose(conversationOf(url));
      return json(choice.engine === "auto" && url.searchParams.get("version") !== "2" ? { engine: "none", reason: "unset" } : choice);
    },
    async transcribe(url: URL, audio: Uint8Array, type: string, mediaTranscribe: () => Promise<{ text: string; language: string | null }>) {
      const language = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(url.searchParams.get("language") ?? "") ? url.searchParams.get("language")! : undefined;
      const { engine } = await choose(conversationOf(url)), started = Date.now();
      if (engine === "auto" || localSpeechEnabled() && engine !== url.searchParams.get("engine"))
        throw new HTTPError(409, "Voice input changed. Record again using your chosen engine.", "voice_changed");
      if (engine === "browser") throw new HTTPError(409, "Voice input on this Host uses this device's speech recognition.");
      if (engine === "none") throw new HTTPError(409, "Choose a voice input engine in Settings → Voice and avatar.");
      let text: string;
      try {
        if (engine === "media") text = (await mediaTranscribe()).text;
        else if (engine === "gemini") text = await voiceInputBackend.transcribeGemini(context, audio, baseType(type), language, AbortSignal.timeout(60_000));
        else {
          const form = new FormData();
          form.set("file", new File([new Uint8Array(audio)], `recording.${baseType(type).includes("mp4") ? "m4a" : "webm"}`, { type: baseType(type) }));
          form.set("model", process.env.OPENOX_VOICE_INPUT_OPENAI_MODEL || "gpt-4o-mini-transcribe");
          const response = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", body: form, credentials: "omit", signal: AbortSignal.timeout(60_000),
            headers: { authorization: `Bearer ${await context.providers.apiKey("openai")}` } });
          if (!response.ok) throw new OxError("operation_failed", `OpenAI couldn't transcribe this (HTTP ${response.status})`, "Try again, or choose another voice input engine.");
          text = String((await response.json() as { text?: unknown }).text ?? "");
        }
      } catch (error) {
        if (error instanceof HTTPError) throw error;
        throw new HTTPError(502, error instanceof Error ? error.message : String(error));
      }
      text = tidyTranscript(text);
      context.logs.info("media", `dictation engine=${engine} bytes=${audio.length} chars=${text.length} ms=${Date.now() - started}`);
      return json({ text, language: null, engine });
    },
    async settings(request: Request) {
      const view = async () => {
        const [settings, available] = await Promise.all([load(), ready()]);
        return { engine: settings.engine ?? "auto", engines: engines.map(id => ({ id, ready: available[id] })) };
      };
      if (request.method === "GET") return json(await view());
      if (request.method !== "PUT") throw new HTTPError(405, "Use GET or PUT");
      const body = await payload<{ engine?: unknown }>(request);
      if (typeof body.engine !== "string" || !(body.engine === "auto" || (engines as string[]).includes(body.engine))) throw new HTTPError(400, "Unknown voice input engine");
      await writeFile(file, JSON.stringify({ engine: body.engine }), { mode: 0o600 }); await chmod(file, 0o600);
      // Decision 0105 (2b-3a): numbered with the settings, so a device's full copy of Settings › Voice is read again.
      context.emit({ type: "settings" });
      return json(await view());
    },
  };
}

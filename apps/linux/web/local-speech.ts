import { nativeShell, type NativeSpeech } from "./client";
import { locale, t } from "./i18n";

export type Recognition = { lang: string; continuous: boolean; interimResults: boolean; start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
  onstart?: (() => void) | null; processLocally?: boolean;
  onspeechstart?: (() => void) | null; onspeechend?: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string; confidence?: number }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null };
type Engine = { new(): Recognition; available?(options: { langs: string[]; processLocally: true }): Promise<string> };
type SpeechWindow = Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine };
export const recognizer = () => (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
export const localSpeech = () => document.documentElement.hasAttribute("data-local-speech");
export type SpeechChoice = { kind: "local" | "service"; message: string; native?: boolean; create(): Recognition } | { kind: "unavailable"; message: string };

export async function automaticSpeech(): Promise<SpeechChoice> {
  const shell = nativeShell(), speech = shell?.speech, Engine = recognizer();
  const language = locale === "zh-Hans" ? "zh-CN" : /^en-/i.test(navigator.language) ? navigator.language : "en-US";
  const name = t(locale === "zh-Hans" ? "speechChinese" : "speechEnglish");
  let missing = false;
  if (speech && typeof AudioWorkletNode !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function") {
    const status = await speech({ action: "status", language, mode: "mixed" });
    if (status === "mixed") return { kind: "local", native: true, message: t("speechMixed"),
      create: () => appleRecognition(speech, language, "mixed") };
    if (status === "ready") return { kind: "local", native: true, message: t(shell.platform === "macos" ? "speechOnMac" : "speechOnPhone", { language: name }),
      create: () => appleRecognition(speech, language) };
    missing = status === "missing";
  }
  if (Engine?.available && "processLocally" in Engine.prototype) {
    const status = await Engine.available({ langs: [language], processLocally: true });
    if (status === "available") return { kind: "local", message: t("speechOnDevice", { language: name }), create() {
      const mic = new Engine();
      mic.lang = language;
      mic.processLocally = true;
      if (!mic.processLocally) throw new Error("On-device recognition unavailable");
      return mic;
    } };
    missing ||= status === "downloadable";
  }
  const reason = t(missing ? "speechMissing" : "speechNotLocal", { language: name });
  if (!Engine) return { kind: "unavailable", message: `${reason} ${t("speechTypeInstead")}` };
  return { kind: "service", message: `${reason} ${t("speechServiceNotice")}`, create() {
    const mic = new Engine();
    mic.lang = language;
    return mic;
  } };
}

function appleRecognition(speech: NativeSpeech, language: string, mode?: "mixed"): Recognition {
  const id = crypto.randomUUID();
  let context: AudioContext | undefined, stream: MediaStream | undefined, node: AudioWorkletNode | undefined;
  let state: "starting" | "listening" | "finishing" | "ended" = "starting";
  let pending = Promise.resolve(), queued = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const mic: Recognition = {
    lang: language, continuous: false, interimResults: true, onresult: null, onerror: null, onend: null,
    start() { void begin().catch(fail); },
    stop() {
      if (state !== "listening") { if (state === "starting") end(); return; }
      state = "finishing";
      node?.port.postMessage("finish");
      stopTracks();
      timeout = setTimeout(() => end("timeout"), 5000);
    },
    abort() { end(); },
  };
  function stopTracks() {
    for (const track of stream?.getTracks() ?? []) track.stop();
  }
  function end(error?: string, finished = false) {
    if (state === "ended") return;
    state = "ended";
    clearTimeout(timeout);
    stopTracks();
    if (node) { node.port.close(); node.disconnect(); }
    if (context) void context.close();
    if (!finished) void speech({ action: "cancel", id }).catch(() => console.warn("Speech cancellation was not confirmed"));
    if (error) mic.onerror?.({ error });
    mic.onend?.();
  }
  function fail(error: unknown) {
    end(error instanceof DOMException && error.name === "NotAllowedError" ? "not-allowed" : "audio-capture");
  }
  async function consume(data: ArrayBuffer | null) {
    if (state === "ended") return;
    const text = data === null ? await speech({ action: "finish", id }) :
      await speech({ action: "audio", id, audio: btoa(String.fromCharCode(...new Uint8Array(data))) });
    if (text) mic.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: data === null })] });
    if (data === null) end(undefined, true);
  }
  async function begin() {
    context = new AudioContext({ sampleRate: 16000 });
    if (context.sampleRate !== 16000) throw new Error("Unsupported audio format");
    await Promise.all([context.audioWorklet.addModule("/speech-pcm-v1.js"), speech({ action: "start", id, language, ...mode ? { mode } : {} })]);
    if (state !== "starting") return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    if (state !== "starting") { stopTracks(); return; }
    for (const track of stream.getTracks()) track.onended = () => end("audio-capture");
    await context.resume();
    if (state !== "starting") return;
    node = new AudioWorkletNode(context, "speech-pcm", { channelCount: 1, channelCountMode: "explicit" });
    node.onprocessorerror = () => end("audio-capture");
    node.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => {
      if (++queued > 16) { end("timeout"); return; }
      pending = pending.then(() => consume(event.data)).catch(fail).finally(() => { queued--; });
    };
    context.createMediaStreamSource(stream).connect(node).connect(context.destination);
    state = "listening";
    mic.onstart?.();
  }
  return mic;
}

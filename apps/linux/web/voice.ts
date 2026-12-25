import { api, APIError, ask, menu, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, t } from "./i18n";
import { automaticSpeech, localSpeech, recognizer, type SpeechChoice } from "./local-speech";
import { speakable, speechChunks } from "../src/speech-text";

export { speakable, speechChunks };

export type MediaFeature = { id: string; model: string; state: string };
export type MediaStatus = { reachable: boolean; capabilities: MediaFeature[]; dictation?: boolean };

let mediaStatus: MediaStatus = { reachable: false, capabilities: [] };
const usable = (id: string) => mediaStatus.reachable && mediaStatus.capabilities.some(feature => feature.id === id && feature.state !== "not_installed");

export async function loadMedia() {
  mediaStatus = await api<MediaStatus>("/api/media").catch(() => ({ reachable: false, capabilities: [] }));
  return mediaStatus;
}
export const canDictate = () => window.isSecureContext && (localSpeech() ||
  (usable("transcription") || mediaStatus.dictation === true) && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined");
export const canSpeak = () => usable("speech");

const message = (error: unknown) => hostText(error instanceof Error ? error.message : String(error));
const recordingTypes = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
const maximumSeconds = 300;

let active: { cancel(): void } | null = null;
let starting = false;
let transcribing = false;
let preparation: AbortController | undefined;

export function cancelDictation() {
  preparation?.abort();
  document.querySelector('dialog[data-testid="speech-consent"]')?.dispatchEvent(new Event("cancel"));
  active?.cancel();
}
/** A recording is starting, running or being transcribed. */
export const dictating = () => !!active || starting || transcribing;
let reviewingSpeech = false;
function interruptDictation() {
  stopVoicePreview();
  if (localSpeech() && !reviewingSpeech) cancelDictation();
}
document.addEventListener("visibilitychange", () => { if (document.hidden) interruptDictation(); });
for (const event of ["pagehide", "offline", "openox-background"]) window.addEventListener(event, interruptDictation);
export function claimMicrophone(cancel: () => void) {
  if (dictating()) return;
  playing?.stop();
  reviewingSpeech = true;
  const claim = active = { cancel };
  return () => { if (active === claim) { active = null; reviewingSpeech = false; } };
}

type RecordMode = { kind: "tap" } | { kind: "hold"; gesture: HoldGesture };
type HoldGesture = { id: number; x: number; y: number; holding: boolean; started: boolean; timer?: ReturnType<typeof setTimeout>;
  session?: { move(x: number, y: number): void; release(): void; interrupt(): void } };

export function dictationButton(row: HTMLElement, textarea: HTMLTextAreaElement, options: { key(): string; insert(text: string, key: string): void;
  send(text: string, key: string): void; hold(): boolean; area(): HTMLElement | null; canHold(): boolean; conversation?(): number | null;
  talk(): { run(): void; working: boolean } | undefined }) {
  const chat = () => { const id = options.conversation?.(); return `?${id ? `conversation=${id}&` : ""}language=${encodeURIComponent(locale)}`; };
  const trial = localSpeech();
  const button = h("button", { type: "button", className: `icon-button composer-mic${trial ? " voice-entry" : ""}`, "data-testid": "dictate",
    "aria-haspopup": trial ? "menu" : null, "aria-expanded": trial ? "false" : null }, icon("mic", trial ? 17 : 20), trial ? t("voiceMenu") : null);
  // Voice input gate, like Muse: a tap records hands-free (Cancel, Stop to edit, or Send); there's no hold-to-talk.
  const handsFree = () => trial || mediaStatus.dictation === true;
  const holding = () => options.hold() && !handsFree();
  const label = () => {
    const hold = holding();
    button.classList.toggle("hold", hold);
    button.setAttribute("aria-label", trial ? t("voiceMenuLabel") : hold ? t("holdToTalk") : handsFree() ? t("dictateMessage") : t("dictate"));
    button.title = trial ? t("voiceMenuLabel") : hold ? t("holdToTalkHint") : handsFree() ? t("dictateMessage") : t("dictate");
  };
  label();
  button.addEventListener("click", event => {
    label();
    if (holding() && event.detail !== 0) return;
    if (dictating()) return;
    if (!trial) { void record({ kind: "tap" }); return; }
    const talk = options.talk();
    menu(button, [
      { label: t("voiceText"), hint: t("voiceTextHint"), icon: "pencil", testID: "voice-dictate", run: () => void record({ kind: "tap" }) },
      ...talk ? [{ label: t("talk"), hint: t(talk.working ? "voiceTaskHint" : "voiceTalkHint"), icon: "chat" as const, testID: "voice-talk", run: talk.run }] : [],
      { label: t("voiceSettings"), separatorBefore: true, icon: "gear", testID: "voice-settings", run: () => { location.hash = "#/settings/voiceinput"; } },
    ], { className: "voice-menu", aboveCenter: true, above: options.area() });
  });
  button.addEventListener("contextmenu", event => { if (holding()) event.preventDefault(); });
  let gesture: HoldGesture | null = null;
  button.addEventListener("pointerdown", event => {
    label();
    if (!holding() || active || starting || transcribing || gesture || event.button !== 0) return;
    if (!options.canHold()) { event.preventDefault(); return; }
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch {}
    const current: HoldGesture = { id: event.pointerId, x: event.clientX, y: event.clientY, holding: true, started: false };
    current.timer = setTimeout(() => { if (current.holding && !active && !starting) { current.started = true; void record({ kind: "hold", gesture: current }); } }, 350);
    gesture = current;
  });
  button.addEventListener("pointermove", event => { if (gesture?.id === event.pointerId) gesture.session?.move(event.clientX, event.clientY); });
  const end = (event: PointerEvent, interrupted: boolean) => {
    if (gesture?.id !== event.pointerId) return;
    const current = gesture;
    gesture = null;
    current.holding = false;
    clearTimeout(current.timer);
    if (current.session) { if (interrupted) current.session.interrupt(); else current.session.release(); }
    else if (!current.started && !interrupted) toast(t("holdToTalkHint"));
  };
  button.addEventListener("pointerup", event => end(event, false));
  button.addEventListener("pointercancel", event => end(event, true));

  async function record(mode: RecordMode) {
    if (dictating() || !row.isConnected) return;
    stopVoicePreview();
    starting = true;
    const key = options.key(), query = chat();
    const attempt = preparation = new AbortController();
    const current = () => !attempt.signal.aborted && row.isConnected && key === options.key() && !document.hidden;
    let destination = "";
    let stream: MediaStream;
    try {
      if (handsFree()) {
        const route = () => api<{ engine: string; reason?: string }>(`/api/media/dictation${query}${trial ? "&version=2" : ""}`, { live: true, signal: attempt.signal });
        const { engine, reason } = await route();
        if (!current()) return;
        if (engine === "none") { toast(t(reason === "unavailable" ? "voiceInputEngineUnavailable" : "voiceInputChooseEngine"), "error"); return; }
        if (engine === "browser") return listen(mode, key);
        if (trial && engine === "auto") {
          const choice = await automaticSpeech();
          if (!current()) return;
          if (choice.kind === "unavailable") { toast(choice.message, "error"); return; }
          if (choice.kind === "service") {
            const consent = await ask({ title: t("speechServiceAsk"), message: choice.message, confirm: t("speechServiceOnce"), testID: "speech-consent", opener: button });
            if (!consent || !current()) return;
            if ((await route()).engine !== "auto") { toast(t("speechCheckFailed"), "error"); return; }
          }
          if (current()) listen(mode, key, choice);
          return;
        }
        if (!["gemini", "openai", "media"].includes(engine)) { toast(t("speechCheckFailed"), "error"); return; }
        if (trial) destination = `&engine=${engine}`;
      }
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { toast(t("voiceInputSetup"), "error"); return; }
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      if (current()) toast(t(error instanceof DOMException && error.name === "NotAllowedError" ? "micDenied" : "speechCheckFailed"), "error");
      return;
    } finally { starting = false; preparation = undefined; }
    if (mode.kind === "hold" && !mode.gesture.holding) {
      for (const track of stream.getTracks()) track.stop();
      toast(t("holdToTalkReady"));
      return;
    }
    if (!current() || active) { for (const track of stream.getTracks()) track.stop(); return; }
    const type = recordingTypes.find(candidate => MediaRecorder.isTypeSupported(candidate)) ?? "";
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
    const chunks: Blob[] = [];
    recorder.addEventListener("dataavailable", event => { if (event.data.size) chunks.push(event.data); });
    const bars = Array.from({ length: 36 }, () => h("span", { className: "level-bar" }));
    const clock = h("span", { className: "recording-time", "data-testid": "recording-time" }, "0:00");
    const status = h("span", { className: "recording-status", "data-testid": "recording-status" }, t("releaseToSend"));
    const cancel = h("button", { type: "button", className: "icon-button", "aria-label": t("cancelDictation"), title: t("cancelDictation"), "data-testid": "dictation-cancel" }, icon("close", 20));
    const done = h("button", { type: "button", className: "icon-button dictation-done", "aria-label": t("stopDictation"), title: t("stopDictation"), "data-testid": "dictation-done" }, icon("check", 20));
    let sendAfter = false;
    const free = handsFree() && mode.kind === "tap", controls = free ? museControls(cancel) : undefined;
    const strip = free
      ? h("div", { className: "recording-strip hands-free", role: "status", "aria-label": t("recording"), "data-testid": "recording" }, cancel, clock, h("span", { className: "level", "aria-hidden": "true" }, ...bars), controls!.stop, controls!.send)
      : mode.kind === "tap"
      ? h("div", { className: "recording-strip", role: "status", "aria-label": t("recording"), "data-testid": "recording" }, cancel, h("span", { className: "level", "aria-hidden": "true" }, ...bars), clock, done)
      : h("div", { className: "recording-strip holding", role: "status", "aria-live": "polite", "data-testid": "recording" }, status, h("span", { className: "level", "aria-hidden": "true" }, ...bars));
    if (free) fitRow(strip);
    row.classList.add("recording");
    if (mode.kind === "hold") { row.classList.add("holding"); button.classList.add("active"); }
    row.insertBefore(strip, row.firstChild);
    const audio = new AudioContext();
    void audio.resume().catch(() => {});
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const levels: number[] = [];
    let loudest = 0;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const started = performance.now();
    let save = true, stopping = false, cancelling = false;
    const finish = (keep: boolean) => {
      if (stopping) return;
      stopping = true;
      save = keep;
      if (recorder.state !== "inactive") recorder.stop();
    };
    const meter = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
      loudest = Math.max(loudest, Math.min(1, Math.sqrt(sum / samples.length) * 4));
      if (!reducedMotion.matches) {
        levels.push(Math.min(1, Math.sqrt(sum / samples.length) * 4));
        if (levels.length > bars.length) levels.shift();
        bars.forEach((bar, index) => { bar.style.transform = `scaleY(${Math.max(0.08, levels[index - (bars.length - levels.length)] ?? 0)})`; });
      }
      const seconds = Math.floor((performance.now() - started) / 1000);
      clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (seconds >= maximumSeconds) finish(mode.kind === "hold" ? !cancelling : true);
    }, 80);
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    };
    if (mode.kind === "tap") document.addEventListener("keydown", keys, true);
    const reset = () => {
      transcribing = false;
      strip.remove();
      row.classList.remove("recording", "holding");
      button.classList.remove("active", "cancel");
      if (mode.kind === "tap" && textarea.isConnected) textarea.focus({ preventScroll: true });
    };
    const transcribe = async (blob: Blob) => {
      transcribing = true;
      const sending = mode.kind === "hold" || sendAfter;
      strip.setAttribute("aria-label", t(sending ? "transcribingAndSending" : "transcribing"));
      // Hands-free keeps the strip (same height) and shows the spinner on Stop, like Muse.
      if (controls) controls.finishing();
      else strip.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" }),
        h("span", { className: "recording-time", "data-testid": "recording-status" }, mode.kind === "hold" ? t("transcribingAndSending") : t("transcribing")));
      try {
        const response = await fetch(`/api/media/transcriptions${query}${destination}`, { method: "POST", body: blob, headers: { "content-type": blob.type }, credentials: "same-origin" });
        const body = await response.json().catch(() => ({})) as { text?: string; error?: string };
        if (!response.ok) throw new APIError(response.status, body.error ?? `HTTP ${response.status}`);
        const text = body.text?.trim();
        if (!text) toast(mode.kind === "hold" ? t("noSpeechSent") : t("nothingHeard"), "error");
        else if (mode.kind === "hold" || sendAfter) options.send(text, key);
        else options.insert(text, key);
      } catch (error) { toast(message(error), "error"); }
      finally { reset(); }
    };
    recorder.addEventListener("stop", () => {
      clearInterval(meter);
      document.removeEventListener("keydown", keys, true);
      for (const track of stream.getTracks()) track.stop();
      void audio.close().catch(() => {});
      active = null;
      // Hands-free: a recording that stayed near silence isn't sent anywhere (models invent text for silence).
      if (save && chunks.length && free && loudest < 0.04) { toast(t("nothingHeard"), "error"); reset(); }
      else if (save && chunks.length) void transcribe(new Blob(chunks, { type: recorder.mimeType || type || "audio/webm" }));
      else reset();
    }, { once: true });
    cancel.addEventListener("click", () => finish(false));
    done.addEventListener("click", () => finish(true));
    controls?.stop.addEventListener("click", () => finish(true));
    controls?.send?.addEventListener("click", () => { sendAfter = true; finish(true); });
    active = { cancel: () => finish(false) };
    if (mode.kind === "hold") mode.gesture.session = {
      move: (x, y) => {
        const area = options.area()?.getBoundingClientRect();
        const slack = cancelling ? 0 : 12;
        const leaving = Math.hypot(x - mode.gesture.x, y - mode.gesture.y) >= 32 && !!area && (y < area.top - slack || x < area.left - slack);
        if (leaving === cancelling) return;
        cancelling = leaving;
        strip.classList.toggle("cancel", leaving);
        button.classList.toggle("cancel", leaving);
        status.textContent = leaving ? t("releaseToCancel") : t("releaseToSend");
      },
      release: () => finish(!cancelling),
      interrupt: () => { if (!stopping) toast(t("recordingInterrupted"), "error"); finish(false); },
    };
    try { recorder.start(250); }
    catch (error) {
      active = null;
      clearInterval(meter);
      document.removeEventListener("keydown", keys, true);
      for (const track of stream.getTracks()) track.stop();
      void audio.close().catch(() => {});
      reset();
      toast(message(error), "error");
      return;
    }
    if (mode.kind === "tap") (controls?.stop ?? done).focus({ preventScroll: true });
  }

  // The recording strip takes the composer row's place at the same height, so the composer doesn't jump (like Muse).
  function fitRow(strip: HTMLElement) { const height = Math.round(row.getBoundingClientRect().height); if (height) { strip.style.height = `${height}px`; strip.style.minHeight = "0"; } }

  // Muse's recording controls on the right: Stop (spinner while finishing) and Send.
  function museControls(cancel: HTMLElement) {
    cancel.setAttribute("aria-label", t("cancelRecording")); cancel.title = t("cancelRecording");
    if (trial) {
      const stop = h("button", { type: "button", className: "button secondary voice-insert", "data-testid": "dictation-stop" }, t("voiceInsert"));
      return { stop, send: null, finishing: () => { stop.disabled = true; stop.textContent = t("transcribing"); } };
    }
    const stop = h("button", { type: "button", className: "icon-button dictation-stop", "aria-label": t("stopRecording"), title: t("stopRecording"), "data-testid": "dictation-stop" }, icon("stop", 18)) as HTMLButtonElement;
    const send = h("button", { type: "button", className: "icon-button dictation-send", "aria-label": t("send"), title: t("send"), "data-testid": "dictation-send" }, icon("send", 18)) as HTMLButtonElement;
    return { stop, send, finishing: () => { stop.disabled = send.disabled = true; (cancel as HTMLButtonElement).disabled = true; stop.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" })); } };
  }

  // This device's speech recognition (Safari, Chrome): it listens live and hands back the final text.
  function listen(mode: RecordMode, key: string, choice?: Exclude<SpeechChoice, { kind: "unavailable" }>) {
    const Engine = recognizer();
    const input = choice ? choice.create() : Engine ? new Engine() : undefined;
    if (!input) { toast(t("voiceInputSetup"), "error"); return; }
    if (mode.kind === "hold" && !mode.gesture.holding) return;
    const recognition = input;
    if (!choice) recognition.lang = document.documentElement.lang || navigator.language;
    recognition.continuous = true; recognition.interimResults = true;
    let finals = "", interim = "", keep = true, cancelling = false, failed = "";
    const heard = h("span", { className: "recording-heard", "data-testid": "recording-heard" });
    const clock = h("span", { className: "recording-time", "data-testid": "recording-time" }, "0:00");
    const cancel = h("button", { type: "button", className: "icon-button", "aria-label": t("cancelDictation"), title: t("cancelDictation"), "data-testid": "dictation-cancel" }, icon("close", 20));
    const done = h("button", { type: "button", className: "icon-button dictation-done", "aria-label": t("stopDictation"), title: t("stopDictation"), "data-testid": "dictation-done" }, icon("check", 20));
    const label = h("span", { className: "recording-status", "data-testid": "recording-status" }, t("releaseToSend"));
    let sendAfter = false;
    const controls = handsFree() && mode.kind === "tap" ? museControls(cancel) : undefined;
    const strip = controls ? h("div", { className: "recording-strip hands-free listening", role: "status", "aria-label": t("recording"), "data-testid": "recording" }, cancel, clock, heard, controls.stop, controls.send)
      : mode.kind === "tap" ? h("div", { className: "recording-strip listening", role: "status", "aria-label": t("recording"), "data-testid": "recording" }, cancel, heard, clock, done)
      : h("div", { className: "recording-strip holding listening", role: "status", "aria-live": "polite", "data-testid": "recording" }, label, heard);
    if (controls) fitRow(strip);
    row.classList.add("recording"); if (mode.kind === "hold") { row.classList.add("holding"); button.classList.add("active"); }
    row.insertBefore(strip, row.firstChild);
    const started = performance.now();
    const tick = setInterval(() => { const seconds = Math.floor((performance.now() - started) / 1000); clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (seconds >= maximumSeconds) finish(true); }, 250);
    const keys = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); } };
    if (mode.kind === "tap") document.addEventListener("keydown", keys, true);
    let stopping = false;
    function finish(save: boolean) {
      if (stopping && save) return;
      stopping = true; keep = save;
      if (save) { if (trial) controls?.finishing(); recognition.stop(); }
      else recognition.abort();
    }
    recognition.onresult = event => {
      interim = "";
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index]!, text = result[0]?.transcript ?? "";
        if (result.isFinal) finals += text; else interim += text;
      }
      heard.textContent = (finals + interim).trim().slice(-80);
    };
    recognition.onerror = event => { if (event.error !== "aborted" && event.error !== "no-speech") failed = event.error === "not-allowed" ? t("micDenied") : t("voiceInputFailed"); };
    recognition.onend = () => {
      clearInterval(tick); document.removeEventListener("keydown", keys, true); active = null;
      strip.remove(); row.classList.remove("recording", "holding"); button.classList.remove("active", "cancel");
      const text = (finals + (keep && !trial ? interim : "")).trim();
      if (failed) toast(failed, "error");
      else if (keep && !text) toast(mode.kind === "hold" ? t("noSpeechSent") : t("nothingHeard"), "error");
      else if (keep && (mode.kind === "hold" || sendAfter)) options.send(text, key);
      else if (keep) options.insert(text, key);
      if (mode.kind === "tap" && textarea.isConnected) textarea.focus({ preventScroll: true });
    };
    cancel.addEventListener("click", () => finish(false));
    done.addEventListener("click", () => finish(true));
    controls?.stop.addEventListener("click", () => finish(true));
    controls?.send?.addEventListener("click", () => { sendAfter = true; finish(true); });
    active = { cancel: () => finish(false) };
    if (mode.kind === "hold") mode.gesture.session = {
      move: (x, y) => {
        const area = options.area()?.getBoundingClientRect();
        const leaving = Math.hypot(x - mode.gesture.x, y - mode.gesture.y) >= 32 && !!area && (y < area.top - (cancelling ? 0 : 12) || x < area.left - (cancelling ? 0 : 12));
        if (leaving === cancelling) return;
        cancelling = leaving; strip.classList.toggle("cancel", leaving); button.classList.toggle("cancel", leaving);
        label.textContent = leaving ? t("releaseToCancel") : t("releaseToSend");
      },
      release: () => finish(!cancelling),
      interrupt: () => { if (!stopping) toast(t("recordingInterrupted"), "error"); finish(false); },
    };
    if (choice?.native && controls) {
      controls.stop.disabled = true;
      heard.textContent = t("speechPreparing");
      recognition.onstart = () => { controls.stop.disabled = false; heard.textContent = t("talkListening"); };
    }
    try { recognition.start(); } catch { failed = t("voiceInputFailed"); recognition.onend?.(); return; }
    if (mode.kind === "tap") (choice?.native ? cancel : controls?.stop ?? done).focus({ preventScroll: true });
  }
  return button;
}

let playing: { button: HTMLButtonElement; stop(): void; preview?: true } | null = null;

export function stopVoicePreview() {
  if (playing?.preview) playing.stop();
}

export function previewVoice(button: HTMLButtonElement, load: (signal: AbortSignal) => Promise<Blob>,
  update: (state: "loading" | "playing" | "idle") => void, failed: () => void) {
  if (playing?.button === button) { playing.stop(); return; }
  if (dictating() || reviewingSpeech) { toast(t("talkPlaybackWait")); return; }
  if (document.hidden || !button.isConnected) return;
  playing?.stop();
  const controller = new AbortController(), player = new Audio();
  let url: string | undefined;
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    player.onended = player.onerror = player.onpause = null;
    player.pause();
    player.removeAttribute("src");
    if (url) URL.revokeObjectURL(url);
    if (playing?.stop === stop) playing = null;
    update("idle");
  };
  const fail = () => {
    if (controller.signal.aborted) return;
    stop();
    failed();
  };
  playing = { button, stop, preview: true };
  update("loading");
  void load(controller.signal).then(async blob => {
    if (controller.signal.aborted || document.hidden || !button.isConnected) { stop(); return; }
    player.onended = player.onpause = stop;
    player.onerror = fail;
    player.src = url = URL.createObjectURL(blob);
    await player.play();
    if (!controller.signal.aborted) update("playing");
  }).catch(fail);
}

export function readAloudButton(text: () => string) {
  const button = h("button", { type: "button", className: "icon-button action", "aria-label": t("readAloud"), title: t("readAloud"), "data-testid": "read-aloud" }, icon("speaker", 18));
  const idle = () => { button.replaceChildren(icon("speaker", 18)); button.setAttribute("aria-label", t("readAloud")); button.title = t("readAloud"); delete button.dataset.state; };
  button.addEventListener("click", () => {
    if (playing?.button === button) { playing.stop(); return; }
    if (reviewingSpeech) { toast(t("talkPlaybackWait")); return; }
    playing?.stop();
    const chunks = speechChunks(speakable(text()));
    if (!chunks.length) return;
    const controller = new AbortController();
    const player = new Audio();
    const urls: string[] = [];
    const stop = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      player.pause();
      player.removeAttribute("src");
      for (const url of urls) URL.revokeObjectURL(url);
      urls.length = 0;
      if (playing?.button === button) playing = null;
      idle();
    };
    playing = { button, stop };
    button.dataset.state = "loading";
    button.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" }));
    button.setAttribute("aria-label", t("stopReading"));
    button.title = t("stopReading");
    const fetchChunk = async (chunk: string) => {
      const response = await fetch("/api/media/speech", { method: "POST", body: JSON.stringify({ text: chunk }), headers: { "content-type": "application/json" },
        credentials: "same-origin", signal: controller.signal });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${response.status}`);
      const blob = await response.blob();
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const url = URL.createObjectURL(blob);
      urls.push(url);
      return url;
    };
    const fetched: Promise<string>[] = [];
    const settled: boolean[] = [];
    let queue: Promise<unknown> = Promise.resolve();
    const request = (index: number) => {
      if (index >= chunks.length || index < fetched.length) return;
      const result = queue.then(() => controller.signal.aborted ? Promise.reject(new DOMException("Aborted", "AbortError")) : fetchChunk(chunks[index]!));
      queue = result.then(() => { settled[index] = true; }, () => {});
      fetched[index] = result;
      result.catch(() => {});
    };
    void (async () => {
      request(0);
      request(1);
      try {
        for (let index = 0; index < chunks.length; index++) {
          if (index && !settled[index]) {
            button.dataset.state = "loading";
            button.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" }));
          }
          const url = await fetched[index]!;
          request(index + 2);
          if (controller.signal.aborted) return;
          player.src = url;
          button.dataset.state = "playing";
          button.replaceChildren(icon("stop", 16));
          await player.play();
          if (controller.signal.aborted) return;
          await new Promise<void>((resolve, reject) => {
            player.onended = () => resolve();
            player.onerror = () => reject(new Error(t("error")));
            controller.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          if (controller.signal.aborted) return;
          URL.revokeObjectURL(url);
          urls.splice(urls.indexOf(url), 1);
        }
        stop();
      } catch (error) {
        if (!controller.signal.aborted) { toast(message(error), "error"); stop(); }
      }
    })();
  });
  return button;
}

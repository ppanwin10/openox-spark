import { api, APIError, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, t } from "./i18n";

export type MediaFeature = { id: string; model: string; state: string };
export type MediaStatus = { reachable: boolean; capabilities: MediaFeature[]; dictation?: boolean };

let mediaStatus: MediaStatus = { reachable: false, capabilities: [] };
const usable = (id: string) => mediaStatus.reachable && mediaStatus.capabilities.some(feature => feature.id === id && feature.state !== "not_installed");

export async function loadMedia() {
  mediaStatus = await api<MediaStatus>("/api/media").catch(() => ({ reachable: false, capabilities: [] }));
  return mediaStatus;
}
export const canDictate = () => (usable("transcription") || mediaStatus.dictation === true) && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
type Recognition = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null };
export const recognizer = () => (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
export const canSpeak = () => usable("speech");

const message = (error: unknown) => hostText(error instanceof Error ? error.message : String(error));
const recordingTypes = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
const maximumSeconds = 300;

let active: { cancel(): void } | null = null;
let starting = false;
let transcribing = false;

export function cancelDictation() { active?.cancel(); }
/** A recording is starting, running or being transcribed. */
export const dictating = () => !!active || starting || transcribing;
let reviewingSpeech = false;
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
  send(text: string, key: string): void; hold(): boolean; area(): HTMLElement | null; canHold(): boolean; conversation?(): number | null }) {
  const chat = () => { const id = options.conversation?.(); return `?${id ? `conversation=${id}&` : ""}language=${encodeURIComponent(locale)}`; };
  const button = h("button", { type: "button", className: "icon-button composer-mic", "data-testid": "dictate" }, icon("mic", 20));
  // Voice input gate, like Muse: a tap records hands-free (Cancel, Stop to edit, or Send); there's no hold-to-talk.
  const handsFree = () => mediaStatus.dictation === true;
  const holding = () => options.hold() && !handsFree();
  const label = () => {
    const hold = holding();
    button.classList.toggle("hold", hold);
    button.setAttribute("aria-label", hold ? t("holdToTalk") : handsFree() ? t("dictateMessage") : t("dictate"));
    button.title = hold ? t("holdToTalkHint") : handsFree() ? t("dictateMessage") : t("dictate");
  };
  label();
  button.addEventListener("click", event => {
    label();
    if (holding() && event.detail !== 0) return;
    if (!active && !starting && !transcribing) void record({ kind: "tap" });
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
    starting = true;
    const key = options.key();
    // Voice input gate: this chat's engine may be the device's own speech recognition rather than the Host.
    if (mediaStatus.dictation) {
      const { engine, reason } = await api<{ engine: string; reason?: string }>(`/api/media/dictation${chat()}`).catch(() => ({ engine: "host", reason: undefined }));
      if (engine === "browser") { starting = false; return listen(mode, key); }
      if (engine === "none") { starting = false; toast(t(reason === "unavailable" ? "voiceInputEngineUnavailable" : "voiceInputChooseEngine"), "error"); return; }
    }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { toast(t("micDenied"), "error"); return; }
    finally { starting = false; }
    if (mode.kind === "hold" && !mode.gesture.holding) {
      for (const track of stream.getTracks()) track.stop();
      toast(t("holdToTalkReady"));
      return;
    }
    if (!row.isConnected || active) { for (const track of stream.getTracks()) track.stop(); return; }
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
        const response = await fetch(`/api/media/transcriptions${chat()}`, { method: "POST", body: blob, headers: { "content-type": blob.type }, credentials: "same-origin" });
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
    controls?.send.addEventListener("click", () => { sendAfter = true; finish(true); });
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
    const stop = h("button", { type: "button", className: "icon-button dictation-stop", "aria-label": t("stopRecording"), title: t("stopRecording"), "data-testid": "dictation-stop" }, icon("stop", 18)) as HTMLButtonElement;
    const send = h("button", { type: "button", className: "icon-button dictation-send", "aria-label": t("send"), title: t("send"), "data-testid": "dictation-send" }, icon("send", 18)) as HTMLButtonElement;
    return { stop, send, finishing: () => { stop.disabled = send.disabled = true; (cancel as HTMLButtonElement).disabled = true; stop.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" })); } };
  }

  // This device's speech recognition (Safari, Chrome): it listens live and hands back the final text.
  function listen(mode: RecordMode, key: string) {
    const Engine = recognizer();
    if (!Engine) { toast(t("voiceInputSetup"), "error"); return; }
    if (mode.kind === "hold" && !mode.gesture.holding) return;
    const recognition = new Engine();
    recognition.lang = document.documentElement.lang || navigator.language;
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
    function finish(save: boolean) { if (stopping) return; stopping = true; keep = save; if (save) recognition.stop(); else recognition.abort(); }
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
      const text = (finals + (keep ? interim : "")).trim();
      if (failed) toast(failed, "error");
      else if (keep && !text) toast(mode.kind === "hold" ? t("noSpeechSent") : t("nothingHeard"), "error");
      else if (keep && (mode.kind === "hold" || sendAfter)) options.send(text, key);
      else if (keep) options.insert(text, key);
      if (mode.kind === "tap" && textarea.isConnected) textarea.focus({ preventScroll: true });
    };
    cancel.addEventListener("click", () => finish(false));
    done.addEventListener("click", () => finish(true));
    controls?.stop.addEventListener("click", () => finish(true));
    controls?.send.addEventListener("click", () => { sendAfter = true; finish(true); });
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
    try { recognition.start(); } catch { recognition.onend?.(); return; }
    if (mode.kind === "tap") (controls?.stop ?? done).focus({ preventScroll: true });
  }
  return button;
}

export function speakable(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]*?\S)\1/g, "$2")
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, 8_000);
}

const wide = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;
const weight = (text: string) => text.length + (text.match(wide)?.length ?? 0);

export function speechChunks(text: string) {
  const sentences = text.match(/[^。！？!?.\n]+[。！？!?.]*\n?|\n/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const limit = [120, 180, 360][chunks.length] ?? 480;
    if (current && weight(current) >= 40 && weight(current + sentence) > limit) { chunks.push(current.trim()); current = ""; }
    current += sentence.length > 1_900 ? sentence.slice(0, 1_900) : sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

let playing: { button: HTMLButtonElement; stop(): void } | null = null;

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

import { needsSpeechReview, speakable, speechChunks } from "../src/speech-text";
import { api, APIError } from "./client";
import { locale, t } from "./i18n";
import { recognizer, type Recognition, type SpeechChoice } from "./local-speech";
import type { ModelChoice } from "./settings";
import { claimMicrophone } from "./voice";

export type SpeechTarget = { chat: number; title: string; model: ModelChoice; activity: number | null; task?: string; viewer?: string; input?: string; inputID?: string; answer?: string };
type Source = Exclude<SpeechChoice, { kind: "unavailable" }>;
export type SpeechReceipt = { id: string; live?: boolean; watched?: boolean; engine: "auto" | "browser"; chat: number; target: "chat" | "task"; checkedFor?: string;
  state: "ready" | "waiting" | "sending" | "sent" | "read" | "review" | "cancelled" | "unknown" };
type Ticket = SpeechReceipt & { live: true; engine: "auto" };
type Panel = {
  read(): SpeechTarget | undefined;
  current(): boolean;
  close(): void;
  name(title: string): void;
  draw(stage: string, message: string, ...buttons: HTMLElement[]): void;
  button(id: string, title: string, action: () => void): HTMLButtonElement;
  review(text: string, original: SpeechTarget): void;
  status: HTMLElement; words: HTMLTextAreaElement; stop: HTMLButtonElement;
};
const path = (turn: Ticket) => `/api/talk/${encodeURIComponent(turn.id)}`;
const match = (a: SpeechTarget, b: SpeechTarget) => a.chat === b.chat && a.viewer === b.viewer && a.model.connectionId === b.model.connectionId &&
  a.model.provider === b.model.provider && a.model.modelId === b.model.modelId && (a.model.thinkingLevel ?? "off") === (b.model.thinkingLevel ?? "off");
export const sameSpeechTarget = (a: SpeechTarget, b?: SpeechTarget) => !!b && match(a, b) && a.task === b.task &&
  a.inputID === b.inputID && (!!a.task || a.activity === b.activity);
const completes = (before: SpeechTarget, now: SpeechTarget) => !before.viewer && !!before.task && !now.task && match(before, now) &&
  !!before.inputID && before.inputID === now.inputID && before.input === now.input && !!now.answer;
export const speechBinding = ({ chat, model, task, activity, viewer }: SpeechTarget, live: boolean) => ({
  json: { version: live ? viewer ? 6 : 5 : viewer ? 4 : 3, chat, expectedModel: model, ...task ? { task } : { activity } },
  ...viewer ? { headers: { "x-openox-viewer": viewer, "x-openox-locked": "false" } } : {},
});
export const checkedSpeech = (ticket: SpeechReceipt, original: SpeechTarget, live: boolean) =>
  ticket.live === (live ? true : undefined) && ticket.watched === (original.viewer ? true : undefined) &&
  ticket.engine === "auto" && ticket.chat === original.chat && ticket.checkedFor === original.task &&
  ticket.target === (original.task ? "task" : "chat") && /^[a-f0-9-]{36}$/u.test(ticket.id) &&
  (original.task ? ticket.state !== "sent" : ticket.state !== "read" && ticket.state !== "waiting");
const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");

export function localOutput(source: Source) {
  if (source.kind !== "local" || source.native || typeof SpeechSynthesisUtterance !== "function" || !window.speechSynthesis) return;
  const engine = recognizer(), support = navigator.mediaDevices?.getSupportedConstraints?.();
  if (!engine || !("onspeechstart" in engine.prototype) || !("onspeechend" in engine.prototype) || !support?.echoCancellation ||
    !support.noiseSuppression || typeof navigator.mediaDevices.getUserMedia !== "function") return;
  return window.speechSynthesis.getVoices().find(voice => voice.localService && voice.lang.split(/[-_]/)[0] === locale.split("-")[0]);
}

export function foregroundConversation(panel: Panel, first: SpeechTarget, source: Source, voice: SpeechSynthesisVoice) {
  let target = first, revision = 0, muted = false, closed = false;
  let track: MediaStreamTrack | undefined, mic: Recognition | undefined, playback: SpeechSynthesisUtterance | undefined;
  let release: (() => void) | undefined, armed: Ticket | undefined, pending: Ticket | undefined;
  let transcript = "", speaking = false, final = false, clear = false, spoken = "", spokenAt = 0;
  let accepted: string | undefined, awaitingSince = 0, lastSpeech = performance.now();
  let settle: ReturnType<typeof setTimeout> | undefined, poll: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController();
  const end = panel.button("end", t("talkLiveEnd"), panel.close);
  const preview = document.createElement("span");
  preview.setAttribute("aria-live", "off");
  const active = (rev: number) => !closed && revision === rev && panel.current();
  const eligible = () => panel.current() && !document.hidden && document.hasFocus() && window.isSecureContext;

  function cutOutput() {
    if (!playback) return;
    playback.onend = playback.onerror = null;
    spokenAt = performance.now();
    playback = undefined;
    window.speechSynthesis.cancel();
  }
  function suspendInput() {
    clearTimeout(settle); clearTimeout(expiry);
    if (track) track.enabled = false;
    const previous = mic;
    mic = undefined;
    if (previous) {
      previous.onspeechstart = previous.onspeechend = previous.onresult = previous.onerror = previous.onend = null;
      previous.abort();
    }
    preview.textContent = "";
  }
  function cutInput() {
    suspendInput();
    if (track) { track.onended = track.onmute = null; track.stop(); track = undefined; }
    release?.(); release = undefined;
  }
  async function discard(ticket: Ticket) {
    const result = await api<Ticket>(path(ticket), { method: "DELETE", live: true, keepalive: true, signal: AbortSignal.timeout(5000) });
    if (result.id !== ticket.id || !checkedSpeech(result, target, true) ||
      result.state !== "cancelled" && result.state !== "review") throw new Error(t("talkUnknown"));
  }
  function endCall() {
    if (closed) return;
    closed = true; revision++;
    lifetime.abort(); clearTimeout(poll); clearTimeout(limit);
    cutInput(); cutOutput();
    if (armed) void discard(armed).catch(() => console.warn("Could not confirm cancellation of the unused Talk turn."));
    armed = undefined;
  }
  function hold(message: string, text = "", uncertain = false) {
    if (closed) return;
    endCall();
    panel.stop.hidden = true;
    if (text) {
      panel.words.value = text; panel.words.hidden = false; panel.words.readOnly = true;
    }
    panel.draw(uncertain ? "unknown" : text ? "review" : "unavailable", message);
  }
  const limit = setTimeout(() => hold(t("talkLiveLimit"), transcript), 30 * 60_000);
  function play(answer: string) {
    if (closed || !eligible() || !answer.trim()) return;
    const short = speechChunks(speakable(answer))[0];
    const line = !short || short.length > 250 || needsSpeechReview(short) || /https?:|```|[<>@]|\d{4}|secret|token|密钥|授权|permission|approval/iu.test(answer)
      ? t("talkLiveReady") : short;
    cutOutput();
    const sound = new SpeechSynthesisUtterance(line);
    sound.voice = voice; sound.lang = voice.lang;
    playback = sound; spoken = normalize(line); spokenAt = performance.now();
    sound.onend = () => { if (playback === sound) { spokenAt = performance.now(); playback = undefined; } };
    sound.onerror = () => { if (playback === sound) hold(t("talkLiveUnavailable")); };
    window.speechSynthesis.speak(sound);
  }
  function showReady() {
    panel.stop.hidden = !target.task || !!target.viewer;
    panel.draw("live", t("talkLiveListening"), panel.button("mute", t("talkLiveMute"), mute), end);
    panel.status.append(preview);
  }
  function mute() {
    if (closed || muted) return;
    muted = true;
    cutInput();
    if (!pending) showMuted();
  }
  function showMuted() {
    revision++; clearTimeout(poll);
    transcript = "";
    panel.draw("muted", t("talkLiveMuted"), panel.button("unmute", t("talkLiveResume"), () => {
      if (!muted || closed || !eligible()) return;
      muted = false; lastSpeech = performance.now();
      void rearm();
    }), end);
  }
  function schedule(rev: number, delay: number) {
    clearTimeout(poll);
    poll = setTimeout(() => void check(rev), delay);
  }
  async function check(rev: number) {
    if (!active(rev)) return;
    const displayed = panel.read();
    if (!eligible() || !displayed || !match(first, displayed)) { hold(t("talkChanged"), transcript); return; }
    if (!sameSpeechTarget(target, displayed)) {
      if (completes(target, displayed) && !speaking && !transcript) { await rearm(); return; }
      hold(t("talkChanged"), transcript); return;
    }
    const ticket = armed;
    if (!ticket) return;
    try {
      const status = await api<Ticket>(path(ticket), { live: true, signal: AbortSignal.timeout(5000) });
      if (!active(rev)) return;
      if (status.id !== ticket.id || !checkedSpeech(status, target, true) || status.state !== "ready") { hold(t("talkChanged"), transcript); return; }
      const idle = performance.now() - lastSpeech;
      if (idle >= 300_000) { mute(); return; }
      if (idle >= 285_000 && !speaking) panel.status.textContent = t("talkLiveSoon");
      schedule(rev, 1500);
    } catch { if (active(rev)) hold(t("speechCheckFailed"), transcript); }
  }
  async function continueAfter(ticket: Ticket, rev: number) {
    if (!active(rev)) return;
    if (!checkedSpeech(ticket, target, true) || pending?.id !== ticket.id || !eligible()) { hold(t("talkUnknown"), transcript, true); return; }
    if (ticket.state === "waiting" || ticket.state === "sending") {
      panel.draw("waiting", t("talkWaiting"), ...ticket.state === "waiting" ? [panel.button("withdraw", t("talkWithdraw"), () => void withdraw(ticket))] : [], end);
      poll = setTimeout(() => void receipt(ticket, rev), 500);
      return;
    }
    if (ticket.state === "review" || ticket.state === "cancelled") {
      hold(t(ticket.state === "review" ? "talkChanged" : "talkCancelled"), transcript); return;
    }
    if (ticket.state !== (target.task ? "read" : "sent")) { hold(t("talkUnknown"), transcript, true); return; }
    accepted = transcript;
    pending = undefined;
    awaitingSince = performance.now();
    await resumeWhenShown(rev);
  }
  async function resumeWhenShown(rev: number) {
    if (!active(rev)) return;
    const displayed = panel.read();
    if (!eligible() || performance.now() - awaitingSince > 6000 || displayed && !match(first, displayed)) { hold(t("talkChanged")); return; }
    if (target.viewer) {
      if (!sameSpeechTarget(target, displayed)) { hold(t("talkChanged")); return; }
      if (muted) showMuted();
      else await rearm();
      return;
    }
    if (!displayed || displayed.input !== accepted || !displayed.inputID || displayed.inputID === target.inputID) {
      poll = setTimeout(() => void resumeWhenShown(rev), 150);
      return;
    }
    if (target.task && displayed.task && target.task !== displayed.task) { hold(t("talkChanged")); return; }
    target = displayed;
    if (muted) showMuted();
    else await rearm();
  }
  async function receipt(ticket: Ticket, rev: number) {
    if (!active(rev)) return;
    try { await continueAfter(await api<Ticket>(path(ticket), { live: true, signal: AbortSignal.timeout(5000) }), rev); }
    catch { if (active(rev)) hold(t("talkUnknown"), transcript, true); }
  }
  async function withdraw(ticket: Ticket) {
    if (closed || pending?.id !== ticket.id) return;
    clearTimeout(poll);
    const rev = ++revision;
    panel.draw("checking", t("previewLoading"), end);
    try { await continueAfter(await api<Ticket>(path(ticket), { method: "DELETE", live: true, signal: AbortSignal.timeout(5000) }), rev); }
    catch { await receipt(ticket, rev); }
  }
  async function review(ticket: Ticket, text: string) {
    armed = undefined;
    endCall();
    panel.stop.hidden = true;
    panel.draw("checking", t("previewLoading"));
    try { await discard(ticket); panel.review(text, target); }
    catch {
      if (!panel.current()) return;
      panel.words.value = text; panel.words.hidden = false; panel.words.readOnly = true;
      panel.draw("unknown", t("speechCheckFailed"));
    }
  }
  async function deliver() {
    if (closed || muted || !armed || speaking) return;
    if (!eligible() || !sameSpeechTarget(target, panel.read())) { hold(t("talkChanged"), transcript); return; }
    const text = transcript.trim(), normalized = normalize(text);
    if (!text || normalized && normalized === spoken && performance.now() - spokenAt < 8000) {
      await rearm(); return;
    }
    const possibleEcho = !!spoken && performance.now() - spokenAt < 8000 && (spoken.includes(normalized) || normalized.includes(spoken));
    if (!final || !clear || !normalized || possibleEcho || needsSpeechReview(text)) {
      return review(armed, text);
    }
    const rev = ++revision;
    clearTimeout(poll); suspendInput();
    const ticket = pending = armed;
    armed = undefined;
    panel.draw("checking", t("previewLoading"), end);
    try {
      const result = await api<Ticket>(path(ticket), { method: "POST", live: true, signal: AbortSignal.timeout(10_000),
        json: { version: 2, final: true, quality: "clear", text } });
      await continueAfter(result, rev);
    } catch (error) {
      if (!active(rev)) return;
      if (error instanceof APIError && error.code === "talk_review") return review(ticket, text);
      if (error instanceof APIError && error.status < 500 && error.status !== 408) { hold(t("talkChanged"), text); return; }
      await receipt(ticket, rev);
    }
  }
  function listen(input: Recognition, stream: MediaStreamTrack, rev: number) {
    mic = input;
    let began = false, ended = false, ambiguous = false;
    input.continuous = true; input.interimResults = true;
    if (!input.processLocally || !input.continuous) { hold(t("talkLiveUnavailable")); return; }
    const current = () => active(rev) && mic === input && !muted;
    const finish = () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (!current()) return;
        clear = clear && began && ended && !speaking && !ambiguous;
        speaking = false;
        void deliver();
      }, final && !speaking ? 900 : 2400);
    };
    input.onspeechstart = () => {
      if (!current()) return;
      if (speaking) ambiguous = true;
      final = clear = false;
      began = true; ended = false;
      speaking = true; lastSpeech = performance.now();
      if (!preview.isConnected) showReady();
      clearTimeout(settle); cutOutput();
    };
    input.onspeechend = () => {
      if (!current()) return;
      if (!speaking) ambiguous = true;
      ended = true; speaking = false; finish();
    };
    input.onresult = event => {
      if (!current()) return;
      if (!eligible()) { panel.close(); return; }
      const parts = Array.from(event.results);
      transcript = parts.map(part => part[0]?.transcript ?? "").join(" ").trim();
      final = parts.length > 0 && parts.every(part => part.isFinal);
      clear = parts.every(part => part.length === 1 && !!part[0]?.transcript.trim() &&
        (part[0].confidence ?? 0) >= 0.9 && (part[0].confidence ?? 0) <= 1);
      preview.textContent = ` ${transcript}`;
      preview.scrollTop = preview.scrollHeight;
      finish();
    };
    input.onstart = () => { if (current()) showReady(); };
    input.onend = input.onerror = () => { if (current()) hold(t("talkLiveUnavailable"), transcript); };
    stream.enabled = true;
    input.start(stream);
    expiry = setTimeout(() => {
      if (!current()) return;
      if (speaking || transcript) hold(t("talkChanged"), transcript);
      else void rearm();
    }, 27_000);
    schedule(rev, 1500);
  }
  function followReply(rev: number, deadline: number) {
    if (!active(rev)) return;
    const shown = panel.read();
    if (!eligible() || !shown) { hold(t("talkChanged")); return; }
    if (completes(target, shown)) { void rearm(); return; }
    if (!sameSpeechTarget(target, shown) || performance.now() >= deadline) { hold(t("talkChanged")); return; }
    poll = setTimeout(() => followReply(rev, deadline), 100);
  }
  async function rearm() {
    if (closed || muted) return;
    const rev = ++revision;
    clearTimeout(poll); suspendInput();
    const previous = armed;
    armed = undefined; transcript = ""; speaking = final = clear = false;
    panel.draw("checking", t("speechPreparing"), end);
    try {
      if (previous) await discard(previous);
      if (!active(rev)) return;
      const shown = panel.read();
      if (!eligible() || !shown || !sameSpeechTarget(target, shown) && !completes(target, shown)) { hold(t("talkChanged")); return; }
      target = shown;
      panel.name(target.title);
      const ticket = await api<Ticket>("/api/talk", { method: "POST", live: true, signal: AbortSignal.timeout(5000), ...speechBinding(target, true) });
      if (!active(rev)) { await discard(ticket); return; }
      armed = ticket;
      if (!checkedSpeech(ticket, target, true) || ticket.state !== "ready" || !eligible()) { hold(t("talkChanged")); return; }
      const after = panel.read();
      if (after && completes(target, after)) { await rearm(); return; }
      if (!sameSpeechTarget(target, after)) { hold(t("talkChanged")); return; }
      if (!track) {
        release = claimMicrophone(panel.close);
        if (!release) { hold(t("talkBusy")); return; }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: { exact: true }, noiseSuppression: { exact: true } } });
        const [audio] = stream.getAudioTracks();
        if (!active(rev) || !audio || stream.getTracks().length !== 1) {
          stream.getTracks().forEach(item => item.stop());
          if (active(rev)) hold(t("talkLiveUnavailable"));
          return;
        }
        track = audio;
        track.onmute = track.onended = () => { if (track === audio) hold(t("talkLiveUnavailable"), transcript); };
      }
      if (!eligible() || !sameSpeechTarget(target, panel.read()) || track.readyState !== "live" ||
        track.getSettings().echoCancellation !== true || track.getSettings().noiseSuppression !== true) { hold(t("talkLiveUnavailable")); return; }
      listen(source.create(), track, rev);
      if (active(rev) && accepted && !target.task && target.input === accepted && target.answer) {
        accepted = undefined;
        play(target.answer);
      }
    } catch (error) {
      if (!active(rev)) return;
      if (error instanceof APIError && error.status === 409 && error.code === "talk_changed" && !armed &&
        target.task && accepted && target.input === accepted) {
        followReply(rev, performance.now() + 2000);
      } else hold(t(error instanceof APIError ? "talkChanged" : "talkLiveUnavailable"), transcript);
    }
  }
  async function stop() {
    const ticket = pending ?? armed;
    if (!ticket || !target.task || target.viewer || !sameSpeechTarget(target, panel.read())) { hold(t("talkStopUnknown")); return; }
    if (ticket === armed) armed = undefined;
    endCall(); panel.stop.hidden = true;
    panel.draw("stopping", t("talkStopping"));
    try {
      const result = await api<{ stopped: boolean }>(`${path(ticket)}/stop`, { method: "POST", live: true, json: { version: 1 }, signal: AbortSignal.timeout(8000) });
      if (panel.current()) panel.draw(result.stopped ? "stopped" : "unknown", t(result.stopped ? "talkStopped" : "talkStopUnknown"));
    } catch { if (panel.current()) panel.draw("unknown", t("talkStopUnknown")); }
  }
  document.addEventListener("input", event => {
    if (event.target instanceof HTMLTextAreaElement && event.target !== panel.words) mute();
  }, { signal: lifetime.signal });
  navigator.mediaDevices.addEventListener?.("devicechange", panel.close, { signal: lifetime.signal });
  window.addEventListener("blur", panel.close, { signal: lifetime.signal });
  return { start: rearm, stop, end: endCall };
}

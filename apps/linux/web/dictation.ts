import { api, APIError, ask, clearToast, menu, nativeShell, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, t } from "./i18n";
import { browserListener, chooseSpeechLanguage, listenTo, spaceBetween, speechLanguageName, speechLanguages, speechPath, SpeechTrouble, wordEnd, type Listener, type SpeechProblem } from "./local-speech";
import { openMicrophone, prepareMicrophone, type Microphone } from "./microphone";
import { haptic } from "./overlay-kit";

// Decision 0301: a tap on the microphone and the message box listens. The words appear in it as they are spoken; ✓ keeps them, × puts the box back.

export type Session = { /** Ends it and leaves the words in the box. */ cancel(): void; /** The page or the app went out of sight, or the Host did. */ away(event: string): void };
export type Box = {
  /** Whose draft it is. */
  key(): string;
  /** Shows the text, and keeps it as that chat's draft. `fresh`: in the shape it takes by itself, whatever it had before. */
  write(text: string, key: string, fresh?: boolean): void;
  /** What a menu has to stay clear of. */
  area(): HTMLElement | null;
  conversation?(): number | null;
  talk(): { run(): void; working: boolean } | undefined;
  /** Takes the microphone, and gives back how to let it go. Nothing when somebody else has it. */
  take(session: Session): (() => void) | undefined;
};

const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch {} };
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const longest = 5 * 60_000, patience = 60_000;

type Engine = { engine: string; reason?: string };
/** Who the Host wants to have speech recognized. When it can't be asked now, what it said last time counts. */
async function engineFor(query: string, signal: AbortSignal): Promise<Engine> {
  const key = "ox.dictation-engine", last = stored(key);
  const asked = api<Engine>(`/api/media/dictation${query}&version=2`, { live: true, signal }).then(answer => { store(key, answer.engine); return answer; });
  if (!last) return asked;
  return Promise.race([asked, sleep(1_200).then(() => ({ engine: last }))]).catch(() => ({ engine: last }));
}

/** A browser may send speech to its maker. It is told once. */
async function agreed(opener: HTMLElement) {
  if (stored("ox.dictation-browser")) return true;
  if (!await ask({ title: t("speechBrowserAsk"), message: t("speechBrowserBody"), confirm: t("cnContinue"), testID: "speech-consent", opener })) return false;
  store("ox.dictation-browser", "1");
  return true;
}

/** A service that takes a whole recording: its words come at the end. */
function recording(stream: MediaStream, level: () => number, upload: string): Listener {
  const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"].find(kind => MediaRecorder.isTypeSupported(kind)) ?? "";
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {}), chunks: Blob[] = [], stopping = new AbortController();
  let loudest = 0;
  const watch = setInterval(() => { loudest = Math.max(loudest, level()); }, 60);
  recorder.addEventListener("dataavailable", event => { if (event.data.size) chunks.push(event.data); });
  recorder.start(250);
  return {
    cancel() { clearInterval(watch); stopping.abort(); if (recorder.state !== "inactive") recorder.stop(); },
    async finish() {
      clearInterval(watch);
      await new Promise<void>(resolve => { recorder.addEventListener("stop", () => resolve(), { once: true }); if (recorder.state === "inactive") resolve(); else recorder.stop(); });
      // Models make up words for silence.
      if (loudest < 0.15 || !chunks.length) return "";
      const body = new Blob(chunks, { type: recorder.mimeType || type || "audio/webm" });
      const response = await fetch(upload, { method: "POST", body, headers: { "content-type": body.type }, credentials: "same-origin", signal: stopping.signal });
      const answer = await response.json().catch(() => ({})) as { text?: string; error?: string };
      if (!response.ok) throw new APIError(response.status, answer.error ?? `HTTP ${response.status}`);
      return answer.text ?? "";
    },
  };
}

/** Where words go: at the cursor or in place of what is selected, with a space where the languages have one. */
function placed(text: string, start: number, end: number, words: string) {
  if (!words) return { text, start, end };
  const left = text.slice(0, start), right = text.slice(end);
  const head = left + (spaceBetween(left, words) ? " " : "") + words;
  return { text: head + (spaceBetween(words, right) ? " " : "") + right, start: head.length, end: head.length };
}

let lastNote: string | undefined;
/** One line about how it went. The next tap on the microphone clears it. */
function note(text: string, kind: "info" | "error" = "info", action?: { label: string; run(): void }) {
  lastNote = text;
  toast(text, kind, undefined, { ...action ? { action } : {}, linger: 6_000, icon: "warning" });
}

export function speakButton(row: HTMLElement, textarea: HTMLTextAreaElement, box: Box) {
  const button = h("button", { type: "button", className: "icon-button composer-mic", "aria-label": t("voiceText"), title: t("voiceText"), "data-testid": "dictate",
    // The box keeps the cursor, and a phone its keyboard.
    onmousedown: (event: Event) => event.preventDefault() }, icon("mic", 20));
  prepareMicrophone();
  let composing = false;
  textarea.addEventListener("compositionstart", () => { composing = true; });
  textarea.addEventListener("compositionend", () => { composing = false; });

  async function languages() {
    const found = await speechLanguages(), talk = box.talk();
    if (!button.isConnected) return;
    const choose = (language: string) => () => void chooseSpeechLanguage(language);
    menu(button, [
      { label: t("speechAutomatic"), hint: t(found.follows === "keyboard" ? "speechKeyboard" : "speechSystem"), checked: !found.choice, testID: "speech-auto", run: choose("") },
      ...found.mine.map(tag => ({ label: speechLanguageName(tag), checked: found.choice === tag, testID: `speech-${tag}`, run: choose(tag) })),
      ...talk ? [{ label: t("talk"), hint: t(talk.working ? "voiceTaskHint" : "voiceTalkHint"), separatorBefore: true, testID: "voice-talk", run: talk.run }] : [],
      { label: t("speechMore"), separatorBefore: !talk, testID: "voice-settings", run: () => { location.hash = "#/settings/voiceinput"; } },
    ], { className: "voice-menu", aboveCenter: true, above: box.area() });
  }

  // Held down, it offers the languages; the click that follows isn't a tap.
  let holding: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined, held = false;
  const release = () => { clearTimeout(holding?.timer); holding = undefined; };
  button.addEventListener("pointerdown", event => {
    release();
    held = false;
    if (event.button) return;
    holding = { x: event.clientX, y: event.clientY, timer: setTimeout(() => { release(); held = true; haptic("medium"); void languages(); }, 450) };
  });
  button.addEventListener("pointermove", event => { if (holding && Math.hypot(event.clientX - holding.x, event.clientY - holding.y) > 10) release(); });
  for (const event of ["pointerup", "pointercancel", "pointerleave"]) button.addEventListener(event, release);
  button.addEventListener("contextmenu", event => { event.preventDefault(); release(); if (!held) void languages(); });
  button.addEventListener("click", event => { if (held) held = false; else void speak(event.detail === 0); });

  /** `keys`: it was started from the keyboard. */
  async function speak(keys: boolean) {
    if (textarea.readOnly || !button.isConnected) return;
    const path = speechPath(), id = box.conversation?.(), query = `?${id ? `conversation=${id}&` : ""}language=${encodeURIComponent(locale)}`;
    const asking = new AbortController(), engine = engineFor(query, AbortSignal.any([asking.signal, AbortSignal.timeout(8_000)]));
    engine.catch(() => {});
    if (lastNote) { clearToast(lastNote); lastNote = undefined; }
    if (path === "browser" && !stored("ox.dictation-browser")) {
      const first = await engine.catch(() => undefined);
      if (first && ["auto", "browser"].includes(first.engine) && !await agreed(button)) return;
      if (!button.isConnected) return;
    }
    // Letters of an input method that aren't confirmed yet become text.
    if (composing) { textarea.blur(); textarea.focus({ preventScroll: true }); }

    const key = box.key(), before = textarea.value, start = textarea.selectionStart, end = textarea.selectionEnd, hint = textarea.placeholder, typing = document.activeElement === textarea;
    const card = !!box.area()?.hasAttribute("data-expanded");
    let over = false, finishing = false, shown = before, said = "", written = "", lastWord = performance.now();
    let microphone: Microphone | undefined, listener: Listener | undefined, sound = () => 0;
    // An app that isn't in front for a moment is no reason to stop: the system's own question about the microphone does that too, and the page hears of it late. One that is left is hidden.
    const give = box.take({ cancel: () => keep(), away: event => { if (event !== "offline" && event !== "openox-background") keep(); } });
    if (!give) { asking.abort(); return; }

    const began = lastWord, still = matchMedia("(prefers-reduced-motion: reduce)");
    const bars = Array.from({ length: 56 }, () => h("i", { style: "transform: scaleY(0.12)" })), levels = bars.map(() => 0);
    const cancel = h("button", { type: "button", className: "icon-button dictation-cancel", "aria-label": t("cancelDictation"), title: t("cancelDictation"), "data-testid": "dictation-cancel",
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => close(true) }, icon("close", 20));
    const done = h("button", { type: "button", className: "send-button dictation-done", "aria-label": t("stopDictation"), title: t("stopDictation"), "data-testid": "dictation-done",
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => void finish() }, icon("check", 20));
    const wave = h("span", { className: "wave", "aria-hidden": "true", "data-testid": "dictation-wave" }, ...bars);
    const status = h("span", { className: "visually-hidden", role: "status", "data-testid": "dictation-status" });
    textarea.before(cancel);
    textarea.after(wave, done, status);
    row.classList.add("listening");
    textarea.placeholder = t("talkListening");
    setTimeout(() => { status.textContent = t("talkListening"); }, 50);
    box.write(before, key);
    textarea.setSelectionRange(start, end);

    const tick = setInterval(() => {
      if (!row.isConnected) { keep(); return; }
      if (!still.matches) {
        levels.shift(); levels.push(finishing ? 0 : sound());
        for (const [index, bar] of bars.entries()) bar.style.transform = `scaleY(${Math.max(0.12, levels[index]!).toFixed(2)})`;
      }
      if (finishing) return;
      reveal();
      const now = performance.now();
      if (now - began >= longest) void finish(t("speechLimit"));
      else if (now - lastWord >= patience) void finish(t("speechQuiet"));
    }, 70);
    const onkeys = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector("dialog[open], .menu")) return;
      const undo = event.key === "Escape";
      if (!undo && (event.key !== "Enter" || event.shiftKey || document.activeElement === cancel)) return;
      event.preventDefault(); event.stopPropagation();
      if (undo) close(true); else void finish();
    };
    // Whoever types or taps into the words goes on from here.
    const taken = () => keep();
    document.addEventListener("keydown", onkeys, true);
    for (const event of ["beforeinput", "compositionstart", "pointerdown"]) textarea.addEventListener(event, taken);
    if (keys) done.focus({ preventScroll: true });

    /** Puts these words in the box. */
    function put(words: string) {
      if (textarea.value !== shown) { close(false); return; }
      written = words;
      const now = placed(before, start, end, words);
      if (now.text === shown && textarea.selectionStart === now.start) return;
      shown = now.text;
      box.write(shown, key);
      textarea.setSelectionRange(now.start, now.end);
      if (now.end === shown.length) textarea.scrollTop = textarea.scrollHeight;
    }
    /** Recognizers hand over several words at once. They come in one after the other, as they were spoken; a correction comes at once. */
    function reveal() {
      if (textarea.value !== shown) { close(false); return; }
      if (written === said) return;
      const more = said.length - written.length;
      put(still.matches || !said.startsWith(written) || more < 3 ? said : said.slice(0, wordEnd(said, written.length + Math.ceil(more / 4))));
    }
    /** Ends it here and leaves the words. */
    function keep(why?: string) {
      if (over) return;
      if (!finishing || !written) put(said);
      close(false);
      if (why) note(why);
    }
    /** `undo`: the box as it was before the tap. */
    function close(undo: boolean) {
      if (over) return;
      over = true;
      asking.abort(); clearInterval(tick);
      document.removeEventListener("keydown", onkeys, true);
      for (const event of ["beforeinput", "compositionstart", "pointerdown"]) textarea.removeEventListener(event, taken);
      listener?.cancel(); microphone?.close();
      give!();
      const caret = undo ? [start, end] : [textarea.selectionStart, textarea.selectionEnd], mine = textarea.value === shown;
      for (const element of [cancel, wave, done, status]) element.remove();
      row.classList.remove("listening");
      textarea.placeholder = hint;
      if (!mine) return;
      box.write(undo ? before : shown, key, undo && !card);
      if (!textarea.isConnected) return;
      textarea.setSelectionRange(caret[0]!, caret[1]!);
      // On a computer someone goes on typing; a phone's keyboard comes when they ask for it.
      if (keys) (undo ? button : textarea).focus({ preventScroll: true });
      else if (!undo && !typing && matchMedia("(pointer: fine)").matches) textarea.focus({ preventScroll: true });
    }
    /** ✓. The last words may still be on their way. */
    async function finish(why?: string) {
      if (over || finishing) return;
      finishing = true;
      done.disabled = true;
      const waiting = setTimeout(() => { if (!over) { done.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" })); status.textContent = t("transcribing"); } }, 250);
      let problem: string | undefined;
      const last = started.then(() => listener?.finish()).catch(error => {
        if (error instanceof APIError) problem = hostText(error.message);
        return undefined;
      });
      // Words that were already in the box don't go because the recognizer has nothing to say at the end.
      const text = (await Promise.race([last, sleep(said ? 6_000 : 60_000).then(() => undefined)]) || said).trim();
      clearTimeout(waiting);
      if (over) return;
      if (text) { said = text; put(text); close(false); if (why || problem) note((why ?? problem)!); return; }
      close(true);
      note(problem ?? why ?? t("nothingHeard"), "info", problem || why ? undefined : { label: t("speechOther"), run: () => void languages() });
    }
    /** It can't go on; what it heard stays. */
    function stopped(problem: SpeechProblem) {
      if (over) return;
      if (said) keep(t(problem === "offline" ? "speechLostOffline" : "speechLost")); else refuse(new SpeechTrouble(problem));
    }
    function refuse(error: unknown) {
      if (over) return;
      close(true);
      explain(error);
    }

    const open = async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new SpeechTrouble("none");
      const opened = microphone = openMicrophone();
      sound = opened.level;
      opened.onlost = () => stopped("failed");
      return await opened.ready;
    };
    const started = (async () => {
      // An app listens from the tap on. A browser has a recognizer with a microphone of its own, or none.
      const app = path === "app" || path === "older";
      if (app) await open();
      const { engine: chosen, reason } = await engine;
      if (over) return;
      if (chosen === "none") throw new SpeechTrouble("none", reason);
      if (["gemini", "openai", "media"].includes(chosen)) {
        const stream = microphone ? await microphone.ready : await open();
        if (over) return;
        microphone!.listen(() => {});
        listener = recording(stream, sound, `/api/media/transcriptions${query}&engine=${chosen}`);
        // It has no words to go by until the end.
        const spoken = setInterval(() => { if (over) clearInterval(spoken); else if (sound() > 0.2) lastWord = performance.now(); }, 200);
      } else if (chosen === "auto" || chosen === "browser") {
        // Safari lends its microphone to one at a time. It doesn't say how loud it is, only that there are words.
        const shared = path === "browser" && "userAgentData" in navigator;
        if (shared) await open();
        else if (!app) sound = () => performance.now() - lastWord < 500 && said ? 0.3 + Math.random() * 0.6 : 0;
        if (over) return;
        const hearing = { stopped, words(text: string) { if (!over && !finishing && text !== said) { said = text; lastWord = performance.now(); } } };
        const found = app ? await listenTo(microphone!, hearing) : await browserListener(hearing);
        if (over) { found.cancel(); return; }
        listener = found;
      } else throw new SpeechTrouble("failed");
      haptic("light");
    })();
    started.catch(refuse);
  }

  /** Why it didn't work, in one sentence, with the way to change that. */
  function explain(error: unknown) {
    const shell = nativeShell(), where = shell?.platform === "macos" ? "Mac" : "Phone";
    const settings = (pane: "microphone" | "speech") => shell?.speechAll ? { label: t("speechOpenSettings"), run: () => void shell.speech!({ action: "settings", pane }) } : undefined;
    if (error instanceof DOMException) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError") note(t(shell ? `speechMic${where}` : "speechMicBrowser"), "error", settings("microphone"));
      else note(t(error.name === "NotFoundError" ? "speechNoMic" : "speechMicBusy"), "error");
      return;
    }
    if (!(error instanceof SpeechTrouble)) { note(t("speechCheckFailed"), "error"); return; }
    const device = t(shell?.platform === "macos" ? "speechThisMac" : shell ? "speechThisPhone" : "speechThisDevice"), language = error.language ? speechLanguageName(error.language) : "";
    const other = { label: t("speechOther"), run: () => void languages() };
    switch (error.problem) {
      case "denied": note(t(shell ? `speechAllow${where}` : "speechMicBrowser"), "error", settings("speech")); return;
      case "off": note(t(`speechOff${where}`), "error"); return;
      case "restricted": note(t("speechRestricted", { device }), "error"); return;
      case "offline": note(language ? t("speechNeedsNet", { language }) : t("speechNoNet"), "error"); return;
      case "unsupported": note(t("speechUnknown"), "error", other); return;
      case "update": note(t("speechUpdate", { language, device }), "error"); return;
      case "none": note(error.language === "unavailable" ? t("voiceInputEngineUnavailable") : error.language ? t("voiceInputChooseEngine") : t("speechNone"), "error"); return;
      default: note(t("speechNotStarted"), "error");
    }
  }
  return button;
}

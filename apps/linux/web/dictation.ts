import { api, APIError, ask, clearToast, menu, nativeShell, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, t } from "./i18n";
import { browserListener, chooseSpeechLanguage, listenTo, refusedSpeech, spaceBetween, speechLanguageName, speechLanguages, speechPath, SpeechTrouble, wordEnd, type Listener, type SpeechProblem } from "./local-speech";
import { openMicrophone, prepareMicrophone, type Microphone } from "./microphone";
import { activeField, haptic } from "./overlay-kit";

// Decision 0301: a tap on the microphone and the message box listens. The words appear in it as they are spoken; ✓ keeps them, × puts the box back.

export type Session = { /** The box is needed for something else: what was said stays in it. */ cancel(): void; /** The page or the app went out of sight, or the Host did. */ away(event: string): void };
export type Box = {
  /** Whose draft it is, or which message is being edited in it. */
  key(): string;
  /** The field that shows this draft now. */
  field(key: string): HTMLTextAreaElement | undefined;
  /** The draft as it is now, also of a chat that isn't open. Nothing once it is gone, such as an edit that was left. */
  read(key: string): string | undefined;
  /** Changes the draft, and what the box shows of it. `fresh`: in the shape it takes by itself, whatever it had before. */
  write(text: string, key: string, fresh?: boolean): void;
  /** Whether the Host is out of reach. */
  away(): boolean;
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

/** Words that were spoken and are still on their way: how to give them up, and whose draft they are for. */
const coming = new Map<() => void, { key: string }>();
/** The same for a recording that waits to be sent again, and for someone who is speaking now. */
let places: { key: string }[] = [];
/** A chat has got another number. Its draft moved there, and so do the words for it. */
export function moveWords(from: string, to: string) { for (const place of places) if (place.key === from) place.key = to; }
export const awaitingWords = () => coming.size > 0;
export function dropWords() { for (const drop of [...coming.keys()]) drop(); }

type Engine = { engine: string; reason?: string };
/** These take a recording as a whole. The others hear someone while they speak. */
const isService = (engine: string | null) => !!engine && ["gemini", "openai", "media"].includes(engine);
const engineKey = "ox.dictation-engine";
/** Who the Host wants to have speech recognized. When it can't be asked now, what it said last time counts. */
async function engineFor(query: string, signal: AbortSignal): Promise<Engine> {
  const last = stored(engineKey);
  const asked = api<Engine>(`/api/media/dictation${query}&version=2`, { live: true, signal }).then(answer => { store(engineKey, answer.engine); return answer; });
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

/** A service that takes a whole recording: its words come at the end. When it couldn't be reached it can be asked again. */
function recording(microphone: Microphone, stream: MediaStream, upload: () => string): Listener {
  const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"].find(kind => MediaRecorder.isTypeSupported(kind)) ?? "";
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {}), chunks: Blob[] = [];
  let loudest = 0, asking = new AbortController();
  const watch = setInterval(() => { loudest = Math.max(loudest, microphone.level()); }, 60);
  const stopped = new Promise<void>(resolve => { recorder.addEventListener("stop", () => resolve(), { once: true }); });
  recorder.addEventListener("dataavailable", event => { if (event.data.size) chunks.push(event.data); });
  recorder.start(250);
  const stop = () => { clearInterval(watch); if (recorder.state !== "inactive") recorder.stop(); };
  return {
    stop,
    cancel() { stop(); asking.abort(); },
    async finish() {
      stop();
      asking = new AbortController();
      await stopped;
      microphone.close();
      // Models make up words for silence.
      if (loudest < 0.15 || !chunks.length) return "";
      const body = new Blob(chunks, { type: recorder.mimeType || type || "audio/webm" });
      const response = await fetch(upload(), { method: "POST", body, headers: { "content-type": body.type }, credentials: "same-origin", signal: asking.signal });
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

/** A Return that is held a little too long isn't a second one. `ms`: it ended by itself, and for that long a Return was still meant for ✓. */
function swallowReturns(ms = 0) {
  const until = performance.now() + ms;
  const stop = () => { document.removeEventListener("keydown", again, true); document.removeEventListener("keyup", stop, true); };
  const again = (event: KeyboardEvent) => { if (event.key === "Enter" && (event.repeat || performance.now() < until)) { event.preventDefault(); event.stopPropagation(); } else stop(); };
  document.addEventListener("keydown", again, true);
  if (ms) setTimeout(stop, ms); else document.addEventListener("keyup", stop, true);
}
/** What comes in `words` after the part that is `written` already, however that was spelled. */
function after(words: string, written: string) {
  const letter = /[\p{L}\p{N}]/u, plain = (text: string) => [...text].filter(one => letter.test(one)).join("").toLowerCase();
  if (!plain(words).startsWith(plain(written))) return "";
  let left = plain(written).length, at = 0;
  for (const one of words) { if (left <= 0) break; at += one.length; if (letter.test(one)) left -= one.toLowerCase().length; }
  return words.slice(at).trimStart();
}

/** Where the cursor is to be in a field that doesn't have the focus. Setting it would move the focus there in WebKit before iOS 18.4, and open a phone's keyboard. */
const cursors = new WeakMap<HTMLTextAreaElement, { text: string; at: [number, number] }>();
function cursorIn(field: HTMLTextAreaElement): [number, number] {
  const kept = cursors.get(field);
  return document.activeElement !== field && kept?.text === field.value ? kept.at : [field.selectionStart, field.selectionEnd];
}
function setCursor(field: HTMLTextAreaElement, start: number, end: number) {
  if (document.activeElement === field) { field.setSelectionRange(start, end); return; }
  if (!cursors.has(field)) field.addEventListener("focus", () => cursors.delete(field), { once: true });
  cursors.set(field, { text: field.value, at: [start, end] });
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
    const asking = new AbortController(), noAnswer = setTimeout(() => asking.abort(new DOMException("No answer", "TimeoutError")), 8_000);
    const engine = engineFor(query, asking.signal).finally(() => clearTimeout(noAnswer));
    engine.catch(() => {});
    if (lastNote) { clearToast(lastNote); lastNote = undefined; }
    // The last recording for this box is still being written down, and its words come first.
    const earlier = [...coming].find(([, place]) => place.key === box.key())?.[0];
    if (earlier) { asking.abort(); note(t("transcribing"), "info", { label: t("cancelDictation"), run: earlier }); return; }
    if (path === "browser" && !stored("ox.dictation-browser")) {
      const first = await engine.catch(() => undefined);
      if (first && ["auto", "browser"].includes(first.engine) && !await agreed(button)) return;
      if (!button.isConnected) return;
    }
    // Letters of an input method that aren't confirmed yet become text.
    if (composing) { textarea.blur(); textarea.focus({ preventScroll: true }); }

    const place = { key: box.key() }, before = textarea.value, [start, end] = cursorIn(textarea), hint = textarea.placeholder, typing = document.activeElement === textarea;
    places = [...coming.values(), place];
    const card = !!box.area()?.hasAttribute("data-expanded");
    // `over`: the box is an ordinary one again. `deaf`: nobody listens any more, and nothing more comes.
    let over = false, deaf = false, finishing = false, open = false, shown = before, said = "", written = "", lastWord = performance.now();
    let microphone: Microphone | undefined, listener: Listener | undefined, tape: Listener | undefined, service = false, sound = () => 0;
    // An app that isn't in front for a moment is no reason to stop: the system's own question about the microphone does that too, and the page hears of it late. One that is left is hidden.
    const give = box.take({ cancel: vacate, away: event => { if (event !== "offline" && event !== "openox-background") leave(); } });
    if (!give) { asking.abort(); return; }

    const began = lastWord, still = matchMedia("(prefers-reduced-motion: reduce)");
    // An app does this itself for its own recognizers.
    const awake = navigator.wakeLock?.request("screen").catch(() => undefined);
    const bars = Array.from({ length: 56 }, () => h("i", { style: "transform: scaleY(0.12)" })), levels = bars.map(() => 0);
    const cancel = h("button", { type: "button", className: "icon-button dictation-cancel", "aria-label": t("cancelDictation"), title: t("cancelDictation"), "data-testid": "dictation-cancel",
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => undo() }, icon("close", 20));
    const done = h("button", { type: "button", className: "send-button dictation-done", "aria-label": t("stopDictation"), title: t("stopDictation"), "data-testid": "dictation-done",
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => void finish() }, icon("check", 20));
    const wave = h("span", { className: "wave", "aria-hidden": "true", "data-testid": "dictation-wave" }, ...bars);
    const status = h("span", { className: "visually-hidden", role: "status", "data-testid": "dictation-status" });
    textarea.before(cancel);
    textarea.after(wave, done, status);
    row.classList.add("listening");
    textarea.placeholder = t("talkListening");
    setTimeout(() => { status.textContent = t("talkListening"); }, 50);
    box.write(before, place.key);
    setCursor(textarea, start, end);

    const tick = setInterval(() => {
      // It is gone, or a message is being edited in it now.
      if (!row.isConnected || box.key() !== place.key) { vacate(); return; }
      if (!still.matches) {
        levels.shift(); levels.push(finishing ? 0 : sound());
        for (const [index, bar] of bars.entries()) bar.style.transform = `scaleY(${Math.max(0.12, levels[index]!).toFixed(2)})`;
      }
      if (textarea.value === shown) reveal(); else if (!finishing) { if (service || tape) leave(); else quit(); return; }
      if (finishing) return;
      const now = performance.now();
      if (now - began >= longest) void finish(t("speechLimit"));
      else if (now - lastWord >= patience) void finish(t("speechQuiet"));
    }, 70);
    const onkeys = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector("dialog[open], .menu")) return;
      const undoes = event.key === "Escape", at = document.activeElement;
      // Another text field has keys of its own, and another button its Return.
      if (at && at !== document.body && !row.contains(at) && (!undoes || activeField())) return;
      if (!undoes && (event.key !== "Enter" || event.shiftKey || document.activeElement === cancel)) return;
      event.preventDefault(); event.stopPropagation();
      if (undoes) { undo(); return; }
      swallowReturns();
      void finish();
    };
    // Whoever types or taps into the words goes on from here. After ✓ that changes nothing: the last words find their place.
    const taken = (event: Event) => {
      if (finishing) return;
      if (event.type === "pointerdown" || written === said || service || tape) { leave(); return; }
      // WebKit drops a letter if the text changes under it, so the rest of the words comes after it.
      const rest = said;
      quit();
      textarea.addEventListener(event.type === "compositionstart" ? "compositionend" : "input", () => setTimeout(() => settle(rest)), { once: true });
    };
    document.addEventListener("keydown", onkeys, true);
    for (const event of ["beforeinput", "compositionstart", "pointerdown"]) textarea.addEventListener(event, taken);
    if (keys) done.focus({ preventScroll: true });
    // On a computer Return is ✓ from now on and Escape is ×, whatever button was used last.
    else if (!activeField() && matchMedia("(pointer: fine)").matches) { textarea.focus({ preventScroll: true }); setCursor(textarea, start, end); }

    /** Recognizers hand over several words at once. They come in one after the other, as they were spoken; a correction comes at once. */
    function reveal() {
      if (written === said) return;
      const more = said.length - written.length;
      settle(still.matches || !said.startsWith(written) || more < 3 ? said : said.slice(0, wordEnd(said, written.length + Math.ceil(more / 4))));
      if (cursorIn(textarea)[1] === shown.length) textarea.scrollTop = textarea.scrollHeight;
    }
    /** Puts these words in place of those that are there, whatever has been written around them since, and also when the chat was left. */
    function settle(words: string) {
      const now = box.read(place.key), was = placed(before, start, end, written), field = box.field(place.key);
      if (now === undefined || words === written) return;
      let from = start, to = written ? was.start : end, more = words;
      if (!words) {
        // A guess that is taken back: the box is as it was.
        if (now === was.text) { written = ""; shown = before; box.write(before, place.key); if (field) setCursor(field, start, end); }
        return;
      }
      if (written ? !now.startsWith(was.text.slice(0, to)) : now !== before) {
        // Somebody has changed the text. The spoken words stay as they are now, and those that aren't there yet are never lost.
        const rest = was.text.slice(to);
        if (written) {
          more = after(words, written) || after(said, written);
          from = to = now.length - (now.endsWith(rest) ? rest.length : 0);
        } else from = to = now.startsWith(before.slice(0, start)) ? start : now.length;
      }
      written = words;
      if (!more) return;
      const next = placed(now, from, to, more);
      const cursor = field && cursorIn(field).map(at => at < from ? at : at > to ? at + next.text.length - now.length : next.start);
      shown = next.text;
      box.write(next.text, place.key);
      if (cursor) setCursor(field, cursor[0]!, cursor[1]!);
    }

    /** Nobody listens any more. */
    function deafen() {
      deaf = true;
      asking.abort();
      listener?.cancel(); tape?.cancel(); microphone?.close();
      coming.delete(undo);
    }
    /** The box is an ordinary one again. */
    function free() {
      if (over) return;
      over = true;
      clearInterval(tick);
      document.removeEventListener("keydown", onkeys, true);
      for (const event of ["beforeinput", "compositionstart", "pointerdown"]) textarea.removeEventListener(event, taken);
      for (const element of [cancel, wave, done, status]) element.remove();
      row.classList.remove("listening");
      textarea.placeholder = hint;
      void awake?.then(lock => lock?.release());
      give!();
      box.write(box.read(place.key) ?? "", place.key);
    }
    function quit() { deafen(); free(); }
    /** ×: the box as it was before the tap. */
    function undo() {
      if (deaf) return;
      const mine = !over && textarea.value === shown;
      quit();
      if (!mine) return;
      box.write(before, place.key, !card);
      if (!textarea.isConnected) return;
      setCursor(textarea, start, end);
      if (keys) button.focus({ preventScroll: true });
    }
    /** The words that are there stay. Those of a service are still to come. */
    function leave(why?: string) {
      if (deaf || finishing) return;
      if (service || tape) { void finish(why); return; }
      settle(said);
      quit();
      if (why) swallowReturns(1_200);
      resume();
      if (why) note(why);
    }
    /** The box is needed for something else, or gone: it and the microphone are free at once. Words on their way still come. */
    function vacate() { leave(); free(); }
    /** On a computer someone goes on typing; a phone's keyboard comes when they ask for it. */
    function resume() {
      const at = document.activeElement;
      if (!textarea.isConnected || at && at !== document.body || !keys && (typing || !matchMedia("(pointer: fine)").matches)) return;
      const cursor = cursorIn(textarea);
      textarea.focus({ preventScroll: true });
      setCursor(textarea, ...cursor);
    }
    /** ✓. The last words may still be on their way. Only × stops them now. */
    async function finish(why?: string) {
      if (deaf || finishing) return;
      const nothing = () => note(why ?? t("nothingHeard"), "info", why ? undefined : { label: t("speechOther"), run: () => void languages() });
      // Nobody has listened yet.
      if (!open && !listener) { undo(); nothing(); return; }
      finishing = true;
      coming.set(undo, place);
      done.disabled = true;
      // It takes in nothing more, also while it isn't known yet who writes it down.
      (listener ?? tape)?.stop?.();
      void microphone?.finish();
      const waiting = setTimeout(() => { if (!over) { done.replaceChildren(h("span", { className: "spinner small", "aria-hidden": "true" })); status.textContent = t("transcribing"); } }, 250);
      let trouble: unknown;
      const last = started.then(() => deaf ? undefined : listener?.finish()).catch((error: unknown) => { trouble = error; return undefined; });
      // A service may take as long as the Host gives it. From a recognizer, words that are there already don't go because it has nothing to say at the end.
      const text = (await Promise.race([last, sleep(service ? 600_000 : said ? 8_000 : 60_000).then(() => undefined)]) || said).trim();
      clearTimeout(waiting);
      if (deaf) return;
      if (why) swallowReturns(1_200);
      if (text) { settle(text); quit(); resume(); if (why) note(why); return; }
      const again = service && listener;
      if (textarea.value === shown) undo(); else quit();
      if (trouble && again) unsent(again, trouble);
      else if (trouble instanceof APIError) note(hostText(trouble.message));
      else nothing();
    }
    /** A recording that couldn't be sent, or not be written down, can be sent again. */
    function unsent(from: Listener, trouble: unknown) {
      note(trouble instanceof APIError ? hostText(trouble.message) : t("speechUnsent"), "error", { label: t("connTryAgain"), run: () => {
        let given = false;
        const drop = () => { given = true; coming.delete(drop); };
        coming.set(drop, place);
        note(t("transcribing"));
        void from.finish().then(words => {
          if (given) return;
          drop();
          if (words.trim()) settle(words.trim()); else note(t("nothingHeard"));
        }, (error: unknown) => { if (!given) { drop(); unsent(from, error); } });
      } });
    }
    /** It can't go on; what it heard stays. */
    function stopped(problem: SpeechProblem) {
      if (deaf || finishing) return;
      if (said || service || tape) leave(service || tape ? undefined : t(problem === "offline" ? "speechLostOffline" : "speechLost")); else refuse(new SpeechTrouble(problem));
    }
    function refuse(error: unknown) {
      if (deaf) return;
      swallowReturns(1_200);
      undo();
      explain(error);
    }

    const listen = async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new SpeechTrouble("none");
      const opened = microphone = openMicrophone();
      sound = opened.level;
      opened.onlost = () => stopped("failed");
      const stream = await opened.ready;
      open = true;
      return stream;
    };
    const started = (async () => {
      // An app listens from the tap on, and so does a service. A browser has a recognizer with a microphone of its own, or none.
      const app = path === "app" || path === "older", last = stored(engineKey);
      let chosen: string | undefined;
      const record = (stream: MediaStream) => recording(microphone!, stream, () => `/api/media/transcriptions${query}&engine=${chosen}`);
      if (app || isService(last)) {
        const stream = await listen();
        if (deaf) return;
        if (!last || isService(last)) tape = record(stream);
      }
      const answer = await engine;
      if (deaf) return;
      chosen = answer.engine;
      if (chosen === "none") throw new SpeechTrouble("none", answer.reason);
      if (isService(chosen)) {
        if (box.away()) throw new SpeechTrouble("away");
        service = true;
        const kept = tape ?? record(microphone ? await microphone.ready : await listen());
        tape = undefined;
        if (deaf) { kept.cancel(); microphone?.close(); return; }
        listener = kept;
        microphone!.listen(() => {});
        // It has no words to go by until the end.
        const spoken = setInterval(() => { if (deaf) clearInterval(spoken); else if (sound() > 0.2) lastWord = performance.now(); }, 200);
      } else if (chosen === "auto" || chosen === "browser") {
        tape?.cancel(); tape = undefined;
        // A browser has heard nothing before its recognizer listens.
        if (!app && finishing) return;
        if (!app) { microphone?.close(); microphone = undefined; sound = () => 0; }
        // Safari lends its microphone to one at a time, and so does Android. It doesn't say how loud it is, only that there are words.
        const agent = (navigator as { userAgentData?: { mobile?: boolean; platform?: string } }).userAgentData;
        if (path === "browser" && agent && !agent.mobile && agent.platform !== "Android") await listen();
        else if (!app) sound = () => performance.now() - lastWord < 500 && said ? 0.3 + Math.random() * 0.6 : 0;
        if (deaf) return;
        const hearing = { stopped, words(text: string) { if (!deaf && !finishing && text !== said) { said = text; lastWord = performance.now(); } } };
        const found = app ? await listenTo(microphone!, hearing) : await browserListener(hearing);
        if (deaf) { found.cancel(); return; }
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
    if (error instanceof DOMException && !["TimeoutError", "AbortError"].includes(error.name)) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError") note(refusedSpeech("microphone"), "error", settings("microphone"));
      else note(t(error.name === "NotFoundError" ? "speechNoMic" : "speechMicBusy"), "error");
      return;
    }
    if (!(error instanceof SpeechTrouble)) { note(t("speechCheckFailed"), "error"); return; }
    const device = t(shell?.platform === "macos" ? "speechThisMac" : shell ? "speechThisPhone" : "speechThisDevice"), language = error.language ? speechLanguageName(error.language) : "";
    const other = { label: t("speechOther"), run: () => void languages() };
    switch (error.problem) {
      case "denied": note(refusedSpeech("speech"), "error", settings("speech")); return;
      case "off": note(t(`speechOff${where}`), "error"); return;
      case "restricted": note(t("speechRestricted", { device }), "error"); return;
      case "offline": note(language ? t("speechNeedsNet", { language }) : t("speechNoNet"), "error"); return;
      case "unsupported": note(t("speechUnknown"), "error", other); return;
      case "update": note(t("speechUpdate", { language, device }), "error"); return;
      case "away": note(t("speechAway"), "error"); return;
      case "none": note(error.language === "unavailable" ? t("voiceInputEngineUnavailable") : error.language ? t("voiceInputChooseEngine") : t("speechNone"), "error"); return;
      default: note(t("speechNotStarted"), "error");
    }
  }
  return button;
}

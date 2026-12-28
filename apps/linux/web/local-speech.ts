import { nativeShell, type NativeSpeech } from "./client";
import { locale, t } from "./i18n";
import { openMicrophone, type Microphone } from "./microphone";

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

// Decision 0301: any language Apple or the browser recognizes, the one being typed in unless the person chose another.

/** Who recognizes speech here: the app around this page, an app from before 0301 (what it knows is asked as before), or the browser. */
export function speechPath(): "app" | "older" | "browser" | undefined {
  const shell = nativeShell();
  if (shell?.speech) return shell.speechAll ? "app" : "older";
  // Within an app's page a browser's recognizer has no permission of its own.
  return !shell && recognizer() ? "browser" : undefined;
}

/** What Apple's recognizer knows in iOS 27. Browsers don't tell; theirs are much the same. */
const known = ("ar-SA ca-ES cs-CZ da-DK de-AT de-CH de-DE el-GR en-AE en-AU en-CA en-GB en-ID en-IE en-IN en-NZ en-PH en-SA en-SG en-US en-ZA es-419 es-CL es-CO es-ES es-MX es-US fi-FI fr-BE fr-CA fr-CH fr-FR "
  + "he-IL hi-IN hi-Latn hr-HR hu-HU id-ID it-CH it-IT ja-JP ko-KR ms-MY nb-NO nl-BE nl-NL pl-PL pt-BR pt-PT ro-RO ru-RU sk-SK sv-SE th-TH tr-TR uk-UA vi-VN wuu-CN yue-CN zh-CN zh-HK zh-TW").split(" ");
const chosen = "ox.dictation-language";
const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch {} };

const parts = (tag: string) => { try { return new Intl.Locale(tag).maximize(); } catch { return undefined; } };
/** The recognizer's own name for a language of this device ("zh-Hans-US" is "zh-CN"). */
function match(tag: string) {
  const wanted = parts(tag), same = known.find(item => item.toLowerCase() === tag.toLowerCase());
  if (same || !wanted) return same;
  const near = known.filter(item => { const have = parts(item); return have?.language === wanted.language && have?.script === wanted.script; });
  const home = parts(`${wanted.language}-${wanted.script}`)?.region;
  return near.find(item => parts(item)?.region === wanted.region) ?? near.find(item => parts(item)?.region === home) ?? near[0];
}
/** The languages of this browser, the page's own first if the browser doesn't have it. */
function ofBrowser() {
  const all = [...navigator.languages?.length ? navigator.languages : [navigator.language]], first = locale === "zh-Hans" && !/^zh\b/i.test(all[0] ?? "") ? ["zh-CN"] : [];
  return [...new Set([...first, ...all].map(match).filter(tag => tag !== undefined))];
}
const listenedFor = () => stored(chosen) || ofBrowser()[0] || "en-US";

export type SpeechLanguages = { /** "" for automatic. */ choice: string; /** The person's own. */ mine: string[]; all: string[]; follows: "keyboard" | "system"; /** Whether speech stays on this device, whichever of the languages it is; and in the one it would listen for now. */ device: boolean; here?: boolean };
export async function speechLanguages(): Promise<SpeechLanguages> {
  const speech = nativeShell()?.speech, path = speechPath();
  if (path === "app") return { ...JSON.parse(await speech!({ action: "languages" })), follows: "keyboard" };
  const choice = stored(chosen) ?? "", mine = ofBrowser().slice(0, 4);
  const device = path === "older" && ["ready", "mixed"].includes(await speech!({ action: "status", language: listenedFor(), mode: "mixed" }));
  return { choice, mine: choice && !mine.includes(choice) ? [...mine, choice] : mine, all: known, follows: "system", device };
}
export async function chooseSpeechLanguage(language: string) {
  if (speechPath() === "app") await nativeShell()!.speech!({ action: "choose", language });
  else store(chosen, language);
}
export function speechLanguageName(tag: string) {
  // The other kinds of Chinese are in the list too.
  if (tag === "zh-CN") return t("speechMandarin");
  try { return new Intl.DisplayNames([locale], { type: "language", languageDisplay: "standard" }).of(tag) ?? tag; } catch { return tag; }
}

/** Why nobody listens, or can't go on. "update": the app is older than this; "none": there is no recognizer here. */
export type SpeechProblem = "denied" | "restricted" | "off" | "offline" | "unsupported" | "failed" | "update" | "none" | "away";
export class SpeechTrouble extends Error {
  readonly problem: SpeechProblem;
  readonly language: string | undefined;
  constructor(problem: SpeechProblem, language?: string) { super(problem); this.problem = problem; this.language = language; }
}
/** Where a refused permission is given. */
export function refusedSpeech(what: "microphone" | "speech") {
  const shell = nativeShell(), where = shell?.platform === "macos" ? "Mac" : "Phone";
  return t(!shell ? "speechMicBrowser" : what === "speech" ? `speechAllow${where}` : `speechMic${where}`);
}
/** Someone who writes down what is said. */
export type Listener = { /** Takes in nothing more. */ stop?(): void; /** The last words. */ finish(): Promise<string>; cancel(): void };
export type Hearing = { /** All the words so far, whenever they come. */ words(text: string): void; stopped(problem: SpeechProblem): void };

/** Has the microphone's sound written down. What was said before this answers is included. */
export async function listenTo(microphone: Microphone, hearing: Hearing): Promise<Listener> {
  const speech = nativeShell()?.speech, path = speechPath(), id = crypto.randomUUID();
  if (!speech || path !== "app" && path !== "older") throw new SpeechTrouble("none");
  if (path === "app") {
    const answer = JSON.parse(await speech({ action: "listen", id })) as { state: string; languages?: string[] };
    if (answer.state !== "listening") throw new SpeechTrouble(answer.state as SpeechProblem, answer.languages?.[0]);
    const read = (reply: string) => JSON.parse(reply) as { text: string; problem?: SpeechProblem };
    return relay(speech, id, microphone, hearing, read, reply => read(reply).text);
  }
  const language = listenedFor(), status = await speech({ action: "status", language, mode: "mixed" });
  if (status !== "mixed" && status !== "ready") throw new SpeechTrouble("update", language);
  await speech({ action: "start", id, language, ...status === "mixed" ? { mode: "mixed" as const } : {} });
  const whole = status === "mixed" ? goingOn() : (part: string) => part;
  return relay(speech, id, microphone, hearing, part => ({ text: whole(part) }), reply => reply);
}

/** Listening for two languages, that app hands over only the last 48 words each of them has, and the first of those may be guesses in the other language. This puts them where they belong in the whole text. */
function goingOn() {
  let whole = "";
  const short = (text: string) => (text.match(oneWord)?.length ?? 0) < 48;
  return (part: string) => {
    // A short text is all there every time.
    if (short(part) && short(whole)) return whole = part || whole;
    // Otherwise its first words that are in the text already say where it goes on. Things are said twice, so the place counts where the two agree for longest.
    let best = { from: 0, at: 0, length: 0 };
    for (let from = 0; from + 8 <= part.length && best.length < 24; from++) {
      const start = part.slice(from, from + 8);
      for (let at = whole.indexOf(start); at >= 0; at = whole.indexOf(start, at + 1)) {
        let length = 8;
        while (at + length < whole.length && whole[at + length] === part[from + length]) length++;
        if (length >= best.length) best = { from, at, length };
      }
    }
    if (best.length) return whole = whole.slice(0, best.at) + part.slice(best.from);
    return part.length > whole.length ? whole = part : whole;
  };
}

function relay(speech: NativeSpeech, id: string, microphone: Microphone, hearing: Hearing, read: (reply: string) => { text: string; problem?: SpeechProblem }, last: (reply: string) => string): Listener {
  // `over`: it gets no more sound. `ended`: it knows that nobody listens any more.
  let over = false, ended = false, waiting = 0, sent = Promise.resolve();
  const cancel = () => {
    if (ended) return;
    over = ended = true;
    void speech({ action: "cancel", id }).catch(() => console.warn("Speech cancellation was not confirmed"));
  };
  const stop = (problem: SpeechProblem) => { if (!over) { cancel(); hearing.stopped(problem); } };
  const send = async (piece: ArrayBuffer) => {
    if (over) return;
    const { text, problem } = read(await speech({ action: "audio", id, audio: btoa(String.fromCharCode(...new Uint8Array(piece))) }));
    if (over) return;
    hearing.words(text);
    if (problem) stop(problem);
  };
  microphone.listen(piece => {
    if (++waiting > 320) { stop("failed"); return; }
    sent = sent.then(() => send(piece)).catch(() => stop("failed")).finally(() => { waiting--; });
  });
  return { cancel, async finish() {
    await microphone.finish();
    await sent;
    if (over) throw new SpeechTrouble("failed");
    over = true;
    const reply = await speech({ action: "finish", id });
    ended = true;
    return last(reply);
  } };
}

const spaceless = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
const wide = "\\u3000-\\u303f\\uff00-\\uffef";
const oneWord = new RegExp(`[${spaceless}]|[^\\s${spaceless}]+`, "gu");
const spacelessEnd = new RegExp(`[${spaceless}]$`, "u"), spacelessStart = new RegExp(`^[${spaceless}]`, "u");
const closedEnd = new RegExp(`(?:[\\s(\\[{“‘"'\`/@#${wide}]|^)$`, "u"), openStart = new RegExp(`^(?:[\\s\\p{Pe}\\p{Pf}.,;:!?…%${wide}]|$)`, "u");
/** Whether two pieces of text need a space between them: Chinese, Japanese and Thai have none between words, and nothing needs one next to a bracket or a full-width mark. */
export const spaceBetween = (left: string, right: string) => !closedEnd.test(left) && !openStart.test(right) && !(spacelessEnd.test(left) && spacelessStart.test(right));
export const joinWords = (left: string, right: string) => left + (spaceBetween(left, right) ? " " : "") + right;
/** The next place, from `at` on, where the text can be cut without cutting a word. */
export function wordEnd(text: string, at: number) {
  while (at < text.length && !/\s/.test(text[at]!) && !spacelessEnd.test(text.slice(0, at))) at++;
  return at;
}

/** The browser's own recognizer, with its own microphone. It ends after a silence; whoever is speaking isn't done, so another one goes on. */
export async function browserListener(hearing: Hearing): Promise<Listener> {
  const Engine = speechPath() === "browser" ? recognizer() : undefined;
  if (!Engine) throw new SpeechTrouble("none");
  const language = listenedFor(), local = !!Engine.available && "processLocally" in Engine.prototype
    && await Engine.available({ langs: [language], processLocally: true }).catch(() => "") === "available";
  let over = false, before = "", now = "", mic: Recognition | undefined, began = 0, short = 0, ended: (() => void) | undefined;
  const text = () => joinWords(before, now.trim());
  const stop = (problem: SpeechProblem) => { if (over) return; over = true; mic?.abort(); hearing.stopped(problem); };
  const start = () => {
    const engine = mic = new Engine();
    engine.lang = language; engine.continuous = true; engine.interimResults = true;
    if (local) engine.processLocally = true;
    began = performance.now();
    engine.onresult = event => {
      if (mic !== engine) return;
      now = Array.from(event.results, result => result[0]?.transcript ?? "").reduce((all, part) => /^\s/.test(part) || !all ? all + part : joinWords(all, part), "");
      if (!over) hearing.words(text());
    };
    engine.onerror = ({ error }) => {
      if (mic !== engine) return;
      const problem: SpeechProblem | undefined = error === "not-allowed" || error === "service-not-allowed" ? "denied" : error === "network" ? "offline" : error === "language-not-supported" ? "unsupported" : undefined;
      if (problem) stop(problem);
    };
    engine.onend = () => {
      if (mic !== engine) return;
      before = text(); now = "";
      if (ended) { ended(); return; }
      if (over) return;
      short = performance.now() - began < 400 ? short + 1 : 0;
      if (short > 3) stop("failed"); else start();
    };
    engine.start();
  };
  try { start(); } catch { throw new SpeechTrouble("failed"); }
  return { cancel() { if (!over) { over = true; mic?.abort(); } }, async finish() {
    if (over) throw new SpeechTrouble("failed");
    await new Promise<void>(resolve => { ended = resolve; setTimeout(resolve, 3_000); mic?.stop(); });
    over = true;
    return text();
  } };
}

/** For Talk, which listens now, and for Settings, which speaks of all the person's languages: who would listen, what to say about it, and one turn of it. */
export async function automaticSpeech(always = false): Promise<SpeechChoice> {
  const shell = nativeShell(), path = speechPath(), device = t(shell?.platform === "macos" ? "speechThisMac" : shell ? "speechThisPhone" : "speechThisDevice");
  if (path === "app" || path === "older") {
    const languages = await speechLanguages(), here = always ? languages.device : languages.here ?? languages.device;
    if (path === "older" && !here) return { kind: "unavailable", message: t("speechUpdate", { language: speechLanguageName(listenedFor()), device }) };
    return { kind: here ? "local" : "service", native: true, message: t(here ? "speechHere" : "speechByApple", { device }), create: oneTurn };
  }
  const Engine = recognizer(), language = listenedFor();
  const here = !!Engine?.available && "processLocally" in Engine.prototype && await Engine.available({ langs: [language], processLocally: true }) === "available";
  // Within an app's page only one that stays on the device can be used.
  if (!Engine || shell && !here) return { kind: "unavailable", message: t("speechNotLocal", { device }) };
  return { kind: here ? "local" : "service", message: t(here ? "speechHere" : "speechByBrowser", { device }), create() {
    const mic = new Engine();
    mic.lang = language;
    if (here) {
      mic.processLocally = true;
      if (!mic.processLocally) throw new Error("On-device recognition unavailable");
    }
    return mic;
  } };
}

/** The app's recognizer for a single phrase, as a browser has it. */
function oneTurn(): Recognition {
  let microphone: Microphone | undefined, listener: Listener | undefined, over = false, limit: ReturnType<typeof setTimeout> | undefined;
  const mic: Recognition = { lang: "", continuous: false, interimResults: true, onresult: null, onerror: null, onend: null,
    start() {
      void begin().catch(error => end(error instanceof DOMException && error.name === "NotAllowedError" ? "not-allowed" : error instanceof SpeechTrouble && error.problem === "denied" ? "service-not-allowed" : "audio-capture"));
    },
    stop() {
      if (over) return;
      if (!listener) { end(); return; }
      limit = setTimeout(() => end("timeout"), 5_000);
      void listener.finish().then(text => { if (!over) { say(text, true); end(); } }, () => end("audio-capture"));
    },
    abort() { end(); } };
  const say = (transcript: string, isFinal: boolean) => { if (transcript) mic.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] }); };
  function end(error?: string) {
    if (over) return;
    over = true;
    clearTimeout(limit);
    listener?.cancel(); microphone?.close();
    if (error) mic.onerror?.({ error });
    mic.onend?.();
  }
  async function begin() {
    const opened = microphone = openMicrophone();
    opened.onlost = () => end("audio-capture");
    await opened.ready;
    if (over) return;
    const found = await listenTo(opened, { words: text => { if (!over) say(text, false); }, stopped: () => end("audio-capture") });
    if (over) { found.cancel(); return; }
    listener = found;
    mic.onstart?.();
  }
  return mic;
}

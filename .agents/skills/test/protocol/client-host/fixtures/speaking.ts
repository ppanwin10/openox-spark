import type { Page } from "../../../../../../apps/linux/node_modules/playwright-core";
import type { Fixture, OpenOptions } from "./model-browser";

/** Decision 0301: the message box while someone speaks. The microphone, and the app or browser that recognizes speech, are the test's: no sound is recorded and none leaves the computer. */
export type Heard = {
  /** How often the microphone was asked for, how many are open now, and what a request to it comes to. */
  asked: number; open: number; deny?: string; holdMic?: boolean;
  /** What the app was asked, without the sound; and of each piece of sound its first and last sample. */
  calls: Record<string, string>[]; pieces: number[][];
  words: string; final?: string; problem?: string; holdListen?: boolean; slow?: number; lag?: number; fail?: boolean; tail?: string[];
  answer: { state: string; languages?: string[]; device?: boolean };
  info: { choice: string; mine: string[]; all: string[]; device: boolean; here?: boolean };
  haptics: string[];
  /** How many pieces the app had when it was asked for the last words. */
  finishedAfter?: number;
};
export type Look = { name: string; phone: boolean; width: number; options: OpenOptions };
export const phone: Look = { name: "phone", phone: true, width: 390, options: { language: "zh", dark: true, touch: true } };
export const desktop: Look = { name: "desktop", phone: false, width: 1280, options: { language: "en" } };
export const openChat = (f: Fixture, look: Look, chat: number, options: OpenOptions = {}) =>
  f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, ...options, hash: `#/c/${chat}` });

/** The microphone: a tone that the test makes loud or quiet, or a level that rises evenly, so that a gap in it can be seen. */
export const microphone = (page: Page, options: { rising?: boolean; browser?: boolean } = {}) => page.evaluate(({ rising }) => {
  const state = { asked: 0, open: 0, calls: [], pieces: [], words: "", haptics: [], answer: { state: "listening", languages: ["zh-CN"], device: true },
    info: { choice: "", mine: ["zh-CN", "en-US"], all: ["ar-SA", "en-US", "fr-FR", "ja-JP", "zh-CN"], device: true } } as any;
  Reflect.set(window, "__heard", state);
  const sound = new AudioContext({ sampleRate: 16000 }), gain = sound.createGain(), tone = sound.createOscillator();
  tone.frequency.value = 220; tone.connect(gain); tone.start(); gain.gain.value = 0.3;
  state.loud = (value: number) => { gain.gain.value = value; };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { async getUserMedia() {
    state.asked++;
    if (state.holdMic) await new Promise<void>(resolve => { state.letMic = resolve; });
    if (state.deny) throw new DOMException("Refused", state.deny);
    await sound.resume();
    const output = sound.createMediaStreamDestination();
    if (rising) {
      const level = sound.createConstantSource();
      level.offset.setValueAtTime(0, sound.currentTime); level.offset.linearRampToValueAtTime(1, sound.currentTime + 60);
      level.connect(output); level.start();
    } else gain.connect(output);
    const track = output.stream.getAudioTracks()[0]!, stop = track.stop.bind(track);
    let live = true;
    const gone = () => { if (live) { live = false; state.open--; } };
    state.open++;
    track.stop = () => { gone(); stop(); };
    // What iOS does when a call comes in.
    state.lose = () => { gone(); stop(); track.dispatchEvent(new Event("ended")); };
    state.mute = (type = "mute") => track.dispatchEvent(new Event(type));
    return output.stream;
  } } });
}, { rising: options.rising === true });

/** The app around the page. `older`: one from before this decision, and what it says about the language. */
export const appSpeech = async (page: Page, options: { platform?: "ios" | "macos"; older?: "mixed" | "ready" | "missing" | "none"; rising?: boolean } = {}) => {
  await microphone(page, options);
  await page.evaluate(({ platform, older }) => {
    const state = Reflect.get(window, "__heard");
    const text = (value: string, problem?: string) => older ? value : JSON.stringify({ text: value, ...problem ? { problem } : {} });
    Reflect.set(window, "openoxNative", { ...Reflect.get(window, "openoxNative"), platform, version: "fixture", haptic(kind: string) { state.haptics.push(kind); }, ...older ? {} : { speechAll: true },
      ...older === "none" ? {} : { async speech(input: Record<string, string>) {
        if (input.action === "audio") {
          const bytes = Uint8Array.from(atob(input.audio!), value => value.charCodeAt(0)), samples = new Int16Array(bytes.buffer);
          state.pieces.push([samples[0], samples[samples.length - 1], samples.length]);
          if (state.lag) await new Promise(resolve => setTimeout(resolve, state.lag));
          if (state.tail?.length) state.words = state.tail.shift();
          if (state.fail) throw new Error("speech unavailable");
          return text(state.words, state.problem);
        }
        state.calls.push(input);
        if (input.action === "status") return older ?? "unsupported";
        if (input.action === "start" && older && older !== "missing") return "";
        if (older && !["finish", "cancel"].includes(input.action!)) throw new Error("speech unavailable");
        if (input.action === "languages") return JSON.stringify(state.info);
        if (input.action === "choose") { state.info.choice = input.language; return ""; }
        if (input.action === "listen") {
          if (state.holdListen) await new Promise<void>(resolve => { state.letListen = resolve; });
          return JSON.stringify(state.answer);
        }
        if (input.action === "finish") {
          state.finishedAfter = state.pieces.length;
          if (state.slow) await new Promise(resolve => setTimeout(resolve, state.slow));
          return text(state.final ?? state.words);
        }
        return "";
      } } });
  }, { platform: options.platform ?? "ios", older: options.older });
};

/** A browser's own recognizer. */
export const browserSpeech = async (page: Page, options: { languages?: string[]; mobile?: boolean; platform?: string } = {}) => {
  await microphone(page);
  await page.evaluate(({ languages, mobile, platform }) => {
    if (mobile !== undefined) Object.defineProperty(navigator, "userAgentData", { configurable: true, value: { mobile, platform } });
    const state = Reflect.get(window, "__heard");
    Object.assign(state, { starts: [], aborts: 0 });
    if (languages) { Object.defineProperty(navigator, "language", { configurable: true, value: languages[0] }); Object.defineProperty(navigator, "languages", { configurable: true, value: languages }); }
    const Engine = class {
      lang = ""; continuous = false; interimResults = false;
      onstart?: () => void; onresult?: (event: object) => void; onerror?: (event: object) => void; onend?: () => void;
      results: object[] = [];
      start() {
        state.starts.push({ lang: this.lang, continuous: this.continuous, interim: this.interimResults });
        // As Chrome has it: finished pieces stay in the list, the one being spoken is its last.
        state.hear = (text: string, final = false) => {
          const last = Object.assign([{ transcript: text }], { isFinal: final });
          const results = [...this.results, last];
          if (final) this.results.push(last);
          this.onresult?.({ resultIndex: results.length - 1, results });
        };
        state.end = () => this.onend?.();
        state.error = (error: string) => { this.onerror?.({ error }); this.onend?.(); };
        this.onstart?.();
      }
      stop() { setTimeout(() => this.onend?.(), 10); }
      abort() { state.aborts++; this.onend?.(); }
    };
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: Engine, configurable: true });
  }, { languages: options.languages, mobile: options.mobile, platform: options.platform });
};

/** Whether this device's own copy of the Host has this text by now. It is written when the page goes out of sight. */
export const copied = (page: Page, text: string) => page.evaluate(async text => {
  if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return false;
  const wait = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const db = await wait(indexedDB.open("ox-offline"));
  try {
    const key = await wait(db.transaction("keys").objectStore("keys").get("copy")) as CryptoKey;
    for (const sealed of await wait(db.transaction("entries").objectStore("entries").getAll()) as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }[])
      if (new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data)).includes(text)) return true;
    return false;
  } catch { return false; } finally { db.close(); }
}, text);

type Heard48 = { text: string; start: number; end: number; confidence: number };
/** What an app from before decision 0301 hands over, one reply for every few words, while it listens for English and Mandarin at once: its `SpeechTrack.resolve` over the last 48 words of each. */
export function olderReplies(english: Heard48[], mandarin: Heard48[], every: number) {
  const before = (one: Heard48, other: Heard48) => { const overlap = one.end - other.start; return Math.round(overlap * 1000) <= 60 && overlap < Math.min(one.end - one.start, other.end - other.start) / 2; };
  const score = (words: Heard48[]) => words.reduce((sum, word) => sum + word.confidence * (word.end - word.start), 0);
  const resolve = (left: Heard48[], right: Heard48[]) => {
    let result = "", previous: boolean | undefined;
    const append = (words: Heard48[], isEnglish: boolean) => {
      const text = words.map(word => word.text).join("");
      if (previous !== undefined && previous !== isEnglish) {
        const next = text.trimStart();
        if (next && !/^\p{P}/u.test(next) && result && !/\s$/.test(result)) result += " ";
        result += next;
      } else result += text;
      previous = isEnglish;
    };
    while (left.length && right.length) {
      if (before(left[0]!, right[0]!)) { append(left.slice(0, 1), true); left = left.slice(1); continue; }
      if (before(right[0]!, left[0]!)) { append(right.slice(0, 1), false); right = right.slice(1); continue; }
      let i = 1, j = 1;
      for (;;) {
        if (i < left.length && !before(right[j - 1]!, left[i]!)) i++;
        else if (j < right.length && !before(left[i - 1]!, right[j]!)) j++;
        else break;
      }
      const difference = score(left.slice(0, i)) - score(right.slice(0, j)), useEnglish = difference === 0 ? previous ?? true : difference > 0;
      append(useEnglish ? left.slice(0, i) : right.slice(0, j), useEnglish);
      left = left.slice(i); right = right.slice(j);
    }
    if (left.length) append(left, true);
    if (right.length) append(right, false);
    return result.trim();
  };
  const end = Math.max(...[...english, ...mandarin].map(word => word.end)), main = english.length > mandarin.length ? english : mandarin, replies: string[] = [];
  for (let count = every; count < main.length + every; count += every) {
    const now = main[count - 1]?.end ?? end, heard = (words: Heard48[]) => words.filter(word => word.end <= now + 0.001).slice(-48);
    replies.push(resolve(heard(english), heard(mandarin)));
  }
  return replies;
}

export const heard = (page: Page) => page.evaluate(() => { const { letMic, letListen, lose, loud, mute, hear, end, error, ...rest } = Reflect.get(window, "__heard"); return rest as any; }) as Promise<Heard & { starts?: { lang: string; continuous: boolean; interim: boolean }[]; aborts?: number }>;
export const set = (page: Page, change: Partial<Heard>) => page.evaluate(value => { Object.assign(Reflect.get(window, "__heard"), value); }, change);
export const does = (page: Page, name: "letMic" | "letListen" | "lose" | "mute" | "loud" | "hear" | "end" | "error", ...args: unknown[]) =>
  page.evaluate(({ name, args }) => { Reflect.get(window, "__heard")[name](...args); }, { name, args });

/** What the message box shows. */
export const seen = (page: Page) => page.evaluate(() => {
  const at = (id: string) => {
    const node = document.querySelector<HTMLElement>(`[data-testid="composer"] [data-testid="${id}"]`), box = node?.getBoundingClientRect();
    return node && box && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden"
      ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: Math.round(box.width), height: Math.round(box.height) } : null;
  };
  const box = document.querySelector<HTMLElement>('[data-testid="composer"]')!, field = box.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!, frame = box.getBoundingClientRect();
  return { box: { top: Math.round(frame.top), bottom: Math.round(frame.bottom), left: Math.round(frame.left), right: Math.round(frame.right), height: Math.round(frame.height) }, card: box.hasAttribute("data-expanded"),
    plus: at("attach"), mic: at("dictate"), send: at("send"), cancel: at("dictation-cancel"), wave: at("dictation-wave"), done: at("dictation-done"), text: at("composer-input"),
    words: field.value, hint: field.placeholder, caret: [field.selectionStart, field.selectionEnd], over: !!document.querySelector(".menu, dialog[open]"), focus: document.activeElement?.getAttribute("data-testid") ?? "" };
});
export const wave = (page: Page) => page.getByTestId("dictation-wave").evaluate(node => [...node.children].map(bar => Number(/scaleY\(([\d.]+)\)/.exec((bar as HTMLElement).style.transform)?.[1] ?? 0)));

/** The menu of the microphone: held on a phone, right-clicked on a computer. */
export const holdMicrophone = async (page: Page, touch: boolean) => {
  const mic = page.getByTestId("dictate");
  if (!touch) { await mic.click({ button: "right" }); return; }
  const at = await mic.evaluate(node => { const box = node.getBoundingClientRect(); return { clientX: box.x + 10, clientY: box.y + 10 }; }), finger = { pointerType: "touch", pointerId: 7, isPrimary: true, button: 0, bubbles: true, ...at };
  await mic.dispatchEvent("pointerdown", finger);
  await page.waitForTimeout(650);
  await mic.dispatchEvent("pointerup", finger);
  // Letting go is a click too.
  await mic.dispatchEvent("click", { bubbles: true, detail: 1 });
};

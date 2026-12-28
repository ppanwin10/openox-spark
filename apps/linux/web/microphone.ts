/** Decision 0301: the microphone as pieces of 16-bit sound at 16 kHz, and how loud it is. It opens in the tap itself, and what is said before anyone listens is kept. */
export type Microphone = {
  /** It is open, or why not. */
  ready: Promise<MediaStream>;
  /** How loud it is now, from 0 to 1. */
  level(): number;
  /** Everything since it opened, then each new piece. */
  listen(take: (piece: ArrayBuffer) => void): void;
  /** Closes it. The last piece has been handed over by then. */
  finish(): Promise<void>;
  close(): void;
  /** Something else took it, such as a call. */
  onlost?: () => void;
};

// Its name changes with its content, so once it has been here a device keeps it.
const captureCode = "/speech-pcm-v1.js";
let fetched = false;
/** Gets the capture code while nobody waits for it. */
export function prepareMicrophone() {
  if (fetched) return;
  fetched = true;
  void fetch(captureCode).catch(() => { fetched = false; });
}

const longest = 160; // pieces of an eighth of a second

export function openMicrophone(): Microphone {
  const context = new AudioContext({ sampleRate: 16_000 });
  // Within the tap: WebKit may not let it start later.
  void context.resume().catch(() => {});
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  const sound = new Float32Array(meter.fftSize);
  let stream: MediaStream | undefined, take: ((piece: ArrayBuffer) => void) | undefined, kept: ArrayBuffer[] = [];
  let closed = false, ending: Promise<void> | undefined, rest: (() => Promise<void>) | undefined, silenced: ReturnType<typeof setTimeout> | undefined;
  const hand = (piece: ArrayBuffer) => {
    if (closed) return;
    if (take) { take(piece); return; }
    kept.push(piece);
    if (kept.length > longest) kept.shift();
  };
  const lost = () => { if (!closed) { microphone.close(); microphone.onlost?.(); } };

  async function open() {
    // The capture code comes from the Host. If it isn't here when the microphone is, the page does the work itself, so that no word waits for the connection.
    let loaded = false;
    void context.audioWorklet?.addModule(captureCode).then(() => { loaded = true; }, () => {});
    const opened = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    if (closed) { for (const track of opened.getTracks()) track.stop(); throw new DOMException("Closed", "AbortError"); }
    stream = opened;
    for (const track of opened.getAudioTracks()) {
      track.addEventListener("ended", lost);
      // iOS silences it for a call; for a moment also when headphones come or go.
      track.addEventListener("mute", () => { clearTimeout(silenced); silenced = setTimeout(lost, 1_200); });
      track.addEventListener("unmute", () => clearTimeout(silenced));
    }
    if (context.state !== "running") void context.resume().catch(() => {});
    const source = context.createMediaStreamSource(opened);
    source.connect(meter);
    if (loaded) {
      const node = new AudioWorkletNode(context, "speech-pcm", { channelCount: 1, channelCountMode: "explicit" });
      let last = () => {};
      node.onprocessorerror = lost;
      node.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => { if (event.data) hand(event.data); else last(); };
      rest = () => new Promise(resolve => { last = resolve; setTimeout(resolve, 300); node.port.postMessage("finish"); });
      source.connect(node).connect(context.destination);
    } else {
      const node = context.createScriptProcessor(2048, 1, 1);
      let next = () => {};
      node.onaudioprocess = event => {
        hand(Int16Array.from(event.inputBuffer.getChannelData(0), value => Math.max(-32_768, Math.min(32_767, Math.round(value * 32_768)))).buffer);
        next();
      };
      rest = () => new Promise(resolve => { next = resolve; setTimeout(resolve, 300); });
      source.connect(node).connect(context.destination);
    }
    return opened;
  }

  const microphone: Microphone = {
    ready: open(),
    level() {
      meter.getFloatTimeDomainData(sound);
      const strength = Math.sqrt(sound.reduce((sum, value) => sum + value * value, 0) / sound.length);
      // In decibels, as the ear has it: from a quiet room (-55) to someone who speaks up (-10). Curved, so that syllables rise out of a voice of any loudness.
      return Math.max(0, Math.min(1, (20 * Math.log10(strength + 1e-6) + 55) / 45)) ** 1.6;
    },
    listen(to) {
      take = to;
      const before = kept;
      kept = [];
      for (const piece of before) to(piece);
    },
    finish() {
      return ending ??= (async () => {
        if (!closed) await rest?.();
        microphone.close();
      })();
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(silenced);
      for (const track of stream?.getTracks() ?? []) track.stop();
      void context.close().catch(() => {});
    },
  };
  // Whoever opened it waits for this; if they have already left, nobody does.
  microphone.ready.catch(() => {});
  return microphone;
}

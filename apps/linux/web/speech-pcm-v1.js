class SpeechPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(2048);
    this.used = 0;
    this.finished = false;
    this.port.onmessage = () => {
      this.finished = true;
      if (this.used) this.port.postMessage(this.samples.slice(0, this.used).buffer);
      this.port.postMessage(null);
    };
  }

  process(inputs) {
    if (this.finished) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.samples[this.used++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.used === this.samples.length) {
        this.port.postMessage(this.samples.buffer);
        this.used = 0;
      }
    }
    return true;
  }
}

registerProcessor("speech-pcm", SpeechPCM);

// RattleChat capture: runs on the audio thread. Converts the microphone signal to
// 16-bit mono and hands the modem worker exact 20 ms chunks (sampleRate / 50 samples),
// the same chunking the Android app and the native decoder use.
class RattleChatCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 50);
    this.buf = new Int16Array(this.size);
    this.fill = 0;
    this.out = null; // MessagePort to the modem worker
    this.port.onmessage = e => { if (e.data.port) this.out = e.data.port; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || !this.out) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.fill++] = Math.round(v * 32767);
      if (this.fill === this.size) {
        this.out.postMessage(this.buf, [this.buf.buffer]);
        this.buf = new Int16Array(this.size);
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('rattlechat-capture', RattleChatCapture);

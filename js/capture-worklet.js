// Runs on the audio thread. Captures microphone samples tagged with the exact
// audio-clock frame they belong to, so every recording can be placed on the
// song's timeline to the sample.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rec = false;
    this.buf = new Float32Array(4096);
    this.n = 0;
    this.bufFrame = 0;
    this.peak = 0;
    this.count = 0;
    this.port.onmessage = e => {
      const c = e.data && e.data.cmd;
      if (c === 'start') { this.rec = true; this.n = 0; }
      else if (c === 'stop') { this.flush(); this.rec = false; this.port.postMessage({ type: 'stopped' }); }
    };
  }
  frame() {
    return typeof currentFrame === 'number' ? currentFrame : Math.round(currentTime * sampleRate);
  }
  flush() {
    if (this.n > 0) {
      const d = this.buf.slice(0, this.n);
      this.port.postMessage({ type: 'chunk', frame: this.bufFrame, data: d }, [d.buffer]);
      this.n = 0;
    }
  }
  process(inputs) {
    const inp = inputs[0];
    const ch = inp && inp[0];
    const len = ch ? ch.length : 128;
    if (ch) {
      for (let i = 0; i < len; i++) {
        const v = ch[i] < 0 ? -ch[i] : ch[i];
        if (v > this.peak) this.peak = v;
      }
    }
    if (this.rec) {
      if (this.n + len > this.buf.length) this.flush();
      if (this.n === 0) this.bufFrame = this.frame();
      if (ch) this.buf.set(ch, this.n); else this.buf.fill(0, this.n, this.n + len);
      this.n += len;
      if (this.n >= this.buf.length) this.flush();
    }
    if (++this.count >= 12) {
      this.port.postMessage({ type: 'level', peak: this.peak });
      this.peak = 0;
      this.count = 0;
    }
    return true;
  }
}
registerProcessor('capture', Capture);

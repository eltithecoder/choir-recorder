// Playback + recording against the song's timeline.
// Audio-file songs play through Web Audio, so timing is exact.
// YouTube songs play in the YouTube player; we continuously measure how the
// video's clock lines up with the audio clock and place each take with that.
import * as eng from './engine.js';

class YTClock {
  constructor(minYt) {
    this.minYt = minYt; this.s = []; this.first = null; this.c = null;
    this.ready = false; this.sawPlaying = false; this.last = null;
  }
  add(h, yt, playing) {
    if (!playing) { this.first = null; return; }
    this.sawPlaying = true;
    if (yt < this.minYt || yt === this.last) return;
    this.last = yt;
    if (this.first === null) this.first = h;
    const d = yt - h;
    if (this.ready && Math.abs(d - this.c) > 0.2) {
      this.s = []; this.first = h; this.ready = false; this.c = null;
      return 'jump';
    }
    if (h - this.first < 0.3) return;
    this.s.push(d);
    if (this.s.length > 400) this.s.shift();
    if (this.s.length >= 6) {
      const a = [...this.s].sort((x, y) => x - y);
      this.c = a[a.length >> 1];
      this.ready = true;
    }
  }
}

export class Transport {
  // o: { dur, start, songBuf, yt, songVolume(), getGuides(excludeVoiceId) -> [{vid, buf, gain}], onTick(t), onStop(info) }
  constructor(o) {
    this.o = o; this.playing = false; this.nodes = []; this.gnodes = [];
    this.vg = new Map(); this.songGain = null; this.lastT = 0;
    this._tick = this._tick.bind(this);
  }

  play(from, opt = {}) {
    if (this.playing) this._halt();
    const o = this.o, c = eng.getCtx();
    this.opt = opt;
    this.from = Math.max(0, Math.min(from, o.dur));
    this.playing = true;
    this.glitch = false;
    this.stopAt = opt.stopAt ?? o.dur;
    if (opt.record) eng.startCapture();
    if (o.yt) {
      this.mode = 'yt';
      this.map = new YTClock(o.start + this.from - 1);
      this.guidesOn = false;
      this.t0 = performance.now();
      o.yt.setVolume(o.songVolume() * 100);
      o.yt.seek(o.start + this.from);
      o.yt.play();
    } else {
      this.mode = 'file';
      this.when = c.currentTime + 0.12;
      if (o.songBuf) this.songGain = this._src(o.songBuf, this.when, this.from, o.songVolume(), this.nodes);
      this._guides(this.when, this.from);
    }
    this._raf = requestAnimationFrame(this._tick);
  }

  _src(buf, when, off, gain, list) {
    const c = eng.getCtx();
    if (off >= buf.duration) return null;
    const s = c.createBufferSource();
    s.buffer = buf;
    const g = c.createGain();
    g.gain.value = gain;
    s.connect(g); g.connect(c.destination);
    s.start(when, Math.max(0, off));
    list.push(s, g);
    return g;
  }

  _guides(when, from) {
    this.vg.clear();
    for (const gd of this.o.getGuides(this.opt.guideExclude)) {
      const g = this._src(gd.buf, when, from, gd.gain, this.gnodes);
      if (g) this.vg.set(gd.vid, g);
    }
  }

  _stopGuides() {
    for (const n of this.gnodes) { try { n.stop && n.stop(); } catch (e) { /* */ } try { n.disconnect(); } catch (e) { /* */ } }
    this.gnodes = [];
    this.vg.clear();
  }

  setVoiceGain(vid, v) { const g = this.vg.get(vid); if (g) g.gain.value = v; }
  setSongVolume(v) {
    if (!this.playing) return;
    if (this.mode === 'yt') this.o.yt.setVolume(v * 100);
    else if (this.songGain) this.songGain.gain.value = v;
  }

  now() {
    if (!this.playing) return this.lastT;
    if (this.mode === 'file') return this.from + Math.max(0, eng.heardNow() - this.when);
    if (this.map.ready) return eng.heardNow() + this.map.c - this.o.start;
    return this.from;
  }

  get syncing() { return this.playing && this.mode === 'yt' && !this.map.ready; }

  _tick() {
    if (!this.playing) return;
    const o = this.o;
    if (this.mode === 'yt') {
      const st = o.yt.state();
      const before = this.map.ready ? this.now() : null;
      const r = this.map.add(eng.heardNow(), o.yt.time(), st === 1);
      if (r === 'jump') {
        this._stopGuides();
        this.guidesOn = false;
        if (this.opt.record && before !== null && before > (this.opt.regionStart ?? 0) - 0.5) this.glitch = true;
      }
      if (this.map.ready && !this.guidesOn) {
        const c = eng.getCtx();
        const when = c.currentTime + 0.08;
        const s = when + this.map.c - o.start;
        if (s < o.dur && s >= 0) this._guides(when, s);
        this.guidesOn = true;
      }
      if (!this.map.sawPlaying && performance.now() - this.t0 > 7000) { this._finish('yt-blocked'); return; }
      if (st === 0) { this._finish('end'); return; }
    }
    const t = this.now();
    this.lastT = t;
    o.onTick(t);
    if (t >= this.stopAt - 0.001 && (this.mode === 'file' || this.map.ready)) { this._finish('end'); return; }
    this._raf = requestAnimationFrame(this._tick);
  }

  stop(reason = 'user') { if (this.playing) this._finish(reason); }

  _halt() {
    this.playing = false;
    cancelAnimationFrame(this._raf);
    for (const n of this.nodes) { try { n.stop && n.stop(); } catch (e) { /* */ } try { n.disconnect(); } catch (e) { /* */ } }
    this.nodes = [];
    this.songGain = null;
    this._stopGuides();
    if (this.mode === 'yt') { try { this.o.yt.pause(); } catch (e) { /* */ } }
  }

  async _finish(reason) {
    const endT = this.now();
    const { opt, map, mode, when, from, glitch } = this;
    this._halt();
    this.lastT = endT;
    let rec = null, anchor = null;
    if (opt.record) {
      rec = await eng.stopCapture();
      if (rec) {
        const sr = eng.getCtx().sampleRate;
        const L = opt.latency || 0;
        if (mode === 'file') anchor = from + (rec.startFrame / sr - L - when);
        else if (map.ready) anchor = rec.startFrame / sr - L + map.c - this.o.start;
      }
    }
    this.o.onStop({ reason, endT, rec, anchor, glitch, opt });
  }
}

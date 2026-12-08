// Stitching takes together ("comping").
// Each take covers a region of song time. Where takes overlap, the one with
// the highest rank wins. Joins get a short raised-cosine crossfade that uses
// the real audio recorded just before/after each region, so nothing clicks.

export const XFADE = 0.03; // seconds

export function segments(takes, dur) {
  const pts = new Set([0, dur]);
  for (const t of takes) {
    pts.add(Math.min(dur, Math.max(0, t.regionStart)));
    pts.add(Math.min(dur, Math.max(0, t.regionEnd)));
  }
  const b = [...pts].sort((x, y) => x - y);
  const segs = [];
  for (let i = 0; i < b.length - 1; i++) {
    const s = b[i], e = b[i + 1];
    if (e - s < 1e-6) continue;
    const m = (s + e) / 2;
    let best = null;
    for (const t of takes) {
      if (t.regionStart <= m && t.regionEnd >= m && (!best || t.rank > best.rank)) best = t;
    }
    const last = segs[segs.length - 1];
    if (last && last.take === best) last.e = e;
    else segs.push({ s, e, take: best });
  }
  return segs;
}

// pcm: Map takeId -> Int16Array. Writes into `out` (Float32Array, length ceil(dur*sr)).
export function renderVoice(takes, pcm, dur, sr, out, xf = XFADE) {
  const N = out ? out.length : Math.ceil(dur * sr);
  if (!out) out = new Float32Array(N);
  else out.fill(0);
  const half = xf / 2;
  for (const g of segments(takes, dur)) {
    const t = g.take;
    if (!t) continue;
    const data = pcm.get(t.id);
    if (!data) continue;
    const tsr = t.sampleRate;
    const off = t.anchor + (t.nudgeMs || 0) / 1000;
    const i0 = Math.max(0, Math.floor((g.s - (g.s > 0 ? half : 0)) * sr));
    const i1 = Math.min(N, Math.ceil((g.e + (g.e < dur ? half : 0)) * sr));
    const fin0 = g.s - half, fout0 = g.e - half;
    const fadeIn = g.s > 0, fadeOut = g.e < dur;
    const same = tsr === sr;
    for (let i = i0; i < i1; i++) {
      const time = i / sr;
      let gain = 1;
      if (fadeIn && time < g.s + half) gain *= time <= fin0 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * (time - fin0) / xf);
      if (fadeOut && time > fout0) gain *= time >= g.e + half ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * (time - fout0) / xf);
      if (gain <= 0) continue;
      const p = (time - off) * tsr;
      let v;
      if (same) {
        const k = Math.round(p);
        if (k < 0 || k >= data.length) continue;
        v = data[k];
      } else {
        const k = Math.floor(p);
        if (k < 0 || k + 1 >= data.length) continue;
        const fr = p - k;
        v = data[k] * (1 - fr) + data[k + 1] * fr;
      }
      out[i] += (v / 32768) * gain;
    }
  }
  return out;
}

export function peaks(data, sr, per = 50) {
  const step = sr / per;
  const n = Math.ceil(data.length / step);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.min(data.length, Math.floor((i + 1) * step));
    let m = 0;
    for (let j = a; j < b; j++) { const v = data[j] < 0 ? -data[j] : data[j]; if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

export function peakOf(data) {
  let m = 0;
  for (let i = 0; i < data.length; i++) { const v = data[i] < 0 ? -data[i] : data[i]; if (v > m) m = v; }
  return m;
}

// Total seconds covered by the union of regions.
export function coverage(takes) {
  const r = takes.map(t => [t.regionStart, t.regionEnd]).sort((a, b) => a[0] - b[0]);
  let sum = 0, cs = -1, ce = -1;
  for (const [s, e] of r) {
    if (s > ce) { if (ce > cs) sum += ce - cs; cs = s; ce = e; }
    else ce = Math.max(ce, e);
  }
  if (ce > cs) sum += ce - cs;
  return sum;
}

export function f32toI16(f) {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    o[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return o;
}

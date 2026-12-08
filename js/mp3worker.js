/* global lamejs */
importScripts('../vendor/lame.min.js');

function toI16(f) {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    o[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return o;
}

onmessage = e => {
  try {
    const { chs, sr, kbps } = e.data;
    const nch = chs.length;
    const enc = new lamejs.Mp3Encoder(nch, sr, kbps);
    const L = toI16(chs[0]);
    const R = nch > 1 ? toI16(chs[1]) : null;
    const n = L.length, block = 1152 * 32;
    const parts = [];
    let step = 0;
    for (let i = 0; i < n; i += block) {
      const out = R ? enc.encodeBuffer(L.subarray(i, i + block), R.subarray(i, i + block)) : enc.encodeBuffer(L.subarray(i, i + block));
      if (out.length) parts.push(new Uint8Array(out));
      if (++step % 8 === 0) postMessage({ progress: i / n });
    }
    const end = enc.flush();
    if (end.length) parts.push(new Uint8Array(end));
    postMessage({ done: true, blob: new Blob(parts, { type: 'audio/mpeg' }) });
  } catch (err) {
    postMessage({ error: String(err && err.message || err) });
  }
};

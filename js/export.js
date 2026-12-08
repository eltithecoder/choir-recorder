// Building the files for the choir (voice tracks, practice mixes) and backups.
import { peakOf } from './comp.js';
import { safeName } from './util.js';
import * as db from './db.js';

export function encodeWav(chs, sr) {
  const n = chs[0].length, c = chs.length;
  const buf = new ArrayBuffer(44 + n * c * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * c * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, c, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * c * 2, true); v.setUint16(32, c * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * c * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) {
    const s = Math.max(-1, Math.min(1, chs[k][i]));
    v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true);
    o += 2;
  }
  return buf;
}

function encodeMp3(chs, sr, onProgress) {
  return new Promise((res, rej) => {
    const w = new Worker(new URL('./mp3worker.js', import.meta.url));
    w.onmessage = e => {
      const m = e.data;
      if (m.progress !== undefined) onProgress && onProgress(m.progress);
      if (m.done) { w.terminate(); res(m.blob); }
      if (m.error) { w.terminate(); rej(new Error('MP3 encoding failed: ' + m.error)); }
    };
    w.onerror = () => { w.terminate(); rej(new Error('MP3 encoding failed')); };
    const copies = chs.map(c => c.slice());
    w.postMessage({ chs: copies, sr, kbps: chs.length > 1 ? 192 : 128 }, copies.map(c => c.buffer));
  });
}

export async function encode(chs, sr, format, onProgress) {
  if (format === 'wav') return new Blob([encodeWav(chs, sr)], { type: 'audio/wav' });
  return encodeMp3(chs, sr, onProgress);
}

// Resample a channel to `sr` and exactly N samples.
function fit(data, fromSr, sr, N) {
  const out = new Float32Array(N);
  if (fromSr === sr) { out.set(data.subarray(0, Math.min(N, data.length))); return out; }
  const r = fromSr / sr;
  for (let i = 0; i < N; i++) {
    const p = i * r, k = Math.floor(p);
    if (k + 1 >= data.length) break;
    out[i] = data[k] + (data[k + 1] - data[k]) * (p - k);
  }
  return out;
}

/*
  voices: [{ name, data: Float32Array }] at sample rate sr (only voices with takes)
  songBuf: AudioBuffer or null
  opts: { solo, practice, full, others, withSong, songLevel, format, norm }
*/
export async function buildExports({ songName, voices, sr, songBuf, opts, onStatus }) {
  const N = voices[0].data.length;
  const base = safeName(songName);
  const ext = opts.format === 'wav' ? 'wav' : 'mp3';
  const TARGET = 0.89; // -1 dB
  const vg = voices.map(v => {
    const p = peakOf(v.data);
    return opts.norm && p > 0.0005 ? Math.min(30, TARGET / p) : 1;
  });
  let song = null, sg = 0;
  if (songBuf && opts.withSong) {
    song = [];
    for (let c = 0; c < Math.min(2, songBuf.numberOfChannels); c++) song.push(fit(songBuf.getChannelData(c), songBuf.sampleRate, sr, N));
    const p = Math.max(...song.map(peakOf));
    sg = opts.songLevel * (opts.norm && p > 0.0005 ? TARGET / p : 1);
  }
  const nch = song ? song.length : 1;

  const finish = chs => {
    const p = Math.max(...chs.map(peakOf));
    const g = opts.norm ? (p > 0.0005 ? TARGET / p : 1) : (p > 0.99 ? 0.99 / p : 1);
    if (g !== 1) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g;
    return chs;
  };
  const mix = (gains, withSong) => {
    const chs = [];
    const ch = withSong ? nch : 1;
    for (let c = 0; c < ch; c++) {
      const out = new Float32Array(N);
      voices.forEach((v, i) => {
        const g = gains[i];
        if (!g) return;
        const d = v.data;
        for (let k = 0; k < N; k++) out[k] += d[k] * g;
      });
      if (withSong && song) {
        const s = song[Math.min(c, song.length - 1)];
        for (let k = 0; k < N; k++) out[k] += s[k] * sg;
      }
      chs.push(out);
    }
    return finish(chs);
  };

  const jobs = [];
  if (opts.solo) voices.forEach((v, i) => jobs.push({ name: `${base} - ${safeName(v.name)}.${ext}`, make: () => mix(voices.map((_, j) => (j === i ? vg[j] : 0)), false) }));
  if (opts.practice && (voices.length > 1 || song)) voices.forEach((v, i) => jobs.push({
    name: `${base} - ${safeName(v.name)} practice.${ext}`,
    make: () => mix(voices.map((_, j) => vg[j] * (j === i ? 1 : opts.others)), true)
  }));
  if (opts.full && voices.length > 1) jobs.push({ name: `${base} - Full choir.${ext}`, make: () => mix(vg, true) });

  const files = [];
  for (let j = 0; j < jobs.length; j++) {
    const job = jobs[j];
    onStatus && onStatus(`Making ${j + 1} of ${jobs.length}: ${job.name}`, j / jobs.length);
    await new Promise(r => setTimeout(r, 30));
    const chs = job.make();
    const blob = await encode(chs, sr, opts.format, p => onStatus && onStatus(`Making ${j + 1} of ${jobs.length}: ${job.name}`, (j + p) / jobs.length));
    files.push({ name: job.name, blob });
  }
  onStatus && onStatus('Done', 1);
  return files;
}

// ---------- Backup files ----------
const MAGIC = 'CHOIRBK1';

export async function makeBackup(song) {
  const keys = [];
  if (song.source.type === 'file') keys.push(db.songKey(song.id));
  for (const t of song.takes) keys.push(db.takeKey(song.id, t.id));
  const meta = { v: 1, song, blobs: [] };
  const parts = [];
  for (const k of keys) {
    const ab = await db.blobs.get(k);
    if (!ab) continue;
    meta.blobs.push({ key: k.slice(song.id.length), size: ab.byteLength });
    parts.push(ab);
  }
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const head = new Uint8Array(12);
  for (let i = 0; i < 8; i++) head[i] = MAGIC.charCodeAt(i);
  new DataView(head.buffer).setUint32(8, json.length, true);
  return new Blob([head, json, ...parts], { type: 'application/octet-stream' });
}

export async function readBackup(file, newId) {
  const ab = await file.arrayBuffer();
  const u8 = new Uint8Array(ab, 0, Math.min(12, ab.byteLength));
  if (ab.byteLength < 12 || String.fromCharCode(...u8.slice(0, 8)) !== MAGIC) throw new Error("This isn't a Choir Recorder backup file.");
  const len = new DataView(ab).getUint32(8, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, len)));
  const song = meta.song;
  song.id = newId;
  let off = 12 + len;
  for (const b of meta.blobs) {
    await db.blobs.put(newId + b.key, ab.slice(off, off + b.size));
    off += b.size;
  }
  song.updatedAt = Date.now();
  await db.songs.put(song);
  return song;
}

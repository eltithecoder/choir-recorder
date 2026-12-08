// Audio engine: one AudioContext, the microphone, sample-accurate capture,
// and headphone-delay measurement.
let ctx = null;
let mic = null;
let workletLoaded = false;
let capture = null;
const levelFns = new Set();

export function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
  }
  return ctx;
}

function setSession(type) {
  // iOS 16.4+: keeps sound playing even when the silent switch is on.
  try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch (e) { /* ignore */ }
}

// Call from inside a tap/click handler (iOS needs this to allow sound).
export function unlock() {
  const c = getCtx();
  setSession(mic ? 'play-and-record' : 'playback');
  if (c.state !== 'running') c.resume().catch(() => {});
  try {
    const s = c.createBufferSource();
    s.buffer = c.createBuffer(1, 1, c.sampleRate);
    s.connect(c.destination);
    s.start();
  } catch (e) { /* ignore */ }
}

export async function resume() {
  const c = getCtx();
  if (c.state !== 'running') { try { await c.resume(); } catch (e) { /* ignore */ } }
  return c;
}

// The audio-clock time of the sound reaching the ears right now.
export function heardNow() {
  const c = getCtx();
  if (c.getOutputTimestamp) {
    const ts = c.getOutputTimestamp();
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      if (isFinite(t)) return t;
    }
  }
  return c.currentTime - (c.outputLatency || 0) - (c.baseLatency || 0);
}

export const micOn = () => !!(mic && mic.stream.active && mic.stream.getAudioTracks().some(t => t.readyState === 'live'));
export const micInfo = () => mic ? { label: mic.label, deviceId: mic.deviceId } : null;

export async function enableMic(deviceId) {
  const c = await resume();
  if (micOn() && (!deviceId || mic.deviceId === deviceId)) return mic;
  disableMic();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('This browser cannot use the microphone here. Open the app over https in Safari or Chrome.');
  }
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
  if (deviceId) audio.deviceId = { exact: deviceId };
  // iOS: the audio session must allow recording *before* asking for the mic,
  // otherwise Safari fails with "AudioSession category is not compatible with audio capture".
  setSession('play-and-record');
  const get = () => navigator.mediaDevices.getUserMedia({ audio });
  let stream;
  try {
    stream = await get();
  } catch (e) {
    if (deviceId && e.name === 'OverconstrainedError') {
      delete audio.deviceId;
      stream = await get();
    } else if (/AudioSession|audio capture/i.test(String(e && e.message))) {
      setSession('auto');
      stream = await get();
    } else throw e;
  }
  setSession('play-and-record');
  if (!workletLoaded) {
    await c.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url).href);
    workletLoaded = true;
  }
  const src = c.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(c, 'capture', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers'
  });
  const sink = c.createGain();
  sink.gain.value = 0;
  src.connect(node);
  node.connect(sink);
  sink.connect(c.destination);
  node.port.onmessage = onWorklet;
  const track = stream.getAudioTracks()[0];
  const st = track.getSettings ? track.getSettings() : {};
  mic = { stream, src, node, sink, deviceId: st.deviceId || deviceId || '', label: track.label || 'Microphone' };
  if (c.state !== 'running') await resume();
  return mic;
}

export function disableMic() {
  if (!mic) return;
  try { mic.src.disconnect(); mic.node.disconnect(); mic.sink.disconnect(); } catch (e) { /* ignore */ }
  mic.stream.getTracks().forEach(t => t.stop());
  mic = null;
  capture = null;
  setSession('playback');
}

export async function listMics() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || 'Microphone ' + (i + 1) }));
  } catch (e) { return []; }
}

export function onLevel(fn) { levelFns.add(fn); return () => levelFns.delete(fn); }

function onWorklet(e) {
  const m = e.data;
  if (m.type === 'level') { for (const f of levelFns) f(m.peak); }
  else if (m.type === 'chunk') { if (capture) capture.chunks.push(m); }
  else if (m.type === 'stopped') { if (capture && capture.done) capture.done(); }
}

export function startCapture() {
  if (!mic) throw new Error('The microphone is off');
  capture = { chunks: [] };
  mic.node.port.postMessage({ cmd: 'start' });
}

// Resolves to { startFrame, data: Float32Array } or null.
export function stopCapture() {
  const cap = capture;
  if (!cap || !mic) return Promise.resolve(null);
  return new Promise(res => {
    let finished = false;
    const fin = () => {
      if (finished) return;
      finished = true;
      if (capture === cap) capture = null;
      res(assemble(cap.chunks));
    };
    cap.done = fin;
    mic.node.port.postMessage({ cmd: 'stop' });
    setTimeout(fin, 1500);
  });
}

function assemble(chunks) {
  if (!chunks.length) return null;
  let s = Infinity, e = 0;
  for (const c of chunks) { s = Math.min(s, c.frame); e = Math.max(e, c.frame + c.data.length); }
  const out = new Float32Array(e - s);
  for (const c of chunks) out.set(c.data, c.frame - s);
  return { startFrame: s, data: out };
}

function makeClick(c) {
  const sr = c.sampleRate, n = Math.round(0.045 * sr);
  const b = c.createBuffer(1, n, sr);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    d[i] = (Math.sin(2 * Math.PI * 1500 * t) * 0.8 + Math.sin(2 * Math.PI * 3100 * t) * 0.2) * Math.exp(-t * 80) * 0.9;
  }
  return b;
}

function waitHeard(t) {
  return new Promise(r => {
    const f = () => (heardNow() >= t ? r() : setTimeout(f, 8));
    f();
  });
}

// Plays clicks in the headphones; the singer says "ta" on each one.
// The delay between click and voice is what every take is corrected by.
export async function measureDelay({ clicks = 10, gap = 0.75, skip = 2, onClick } = {}) {
  const c = await resume();
  if (!micOn()) throw new Error('The microphone is off');
  const click = makeClick(c);
  startCapture();
  const t0 = c.currentTime + 0.9;
  const whens = [];
  const nodes = [];
  for (let i = 0; i < clicks; i++) {
    const w = t0 + i * gap;
    whens.push(w);
    const s = c.createBufferSource();
    s.buffer = click;
    const g = c.createGain();
    g.gain.value = 0.8;
    s.connect(g); g.connect(c.destination);
    s.start(w);
    nodes.push(s);
  }
  for (let i = 0; i < clicks; i++) { await waitHeard(whens[i]); onClick && onClick(i); }
  await new Promise(r => setTimeout(r, gap * 1000 + 300));
  const rec = await stopCapture();
  if (!rec) return { ok: false, count: 0 };
  return analyzeDelay(rec, whens.slice(skip), c.sampleRate);
}

export function analyzeDelay(rec, whens, sr) {
  const d = rec.data, s0 = rec.startFrame;
  let noise = 0;
  const nN = Math.min(d.length, Math.round(0.35 * sr));
  for (let i = 0; i < nN; i++) noise = Math.max(noise, Math.abs(d[i]));
  const offs = [];
  for (const w of whens) {
    const a = Math.round((w - 0.15) * sr) - s0, b = Math.round((w + 0.6) * sr) - s0;
    if (a < 0 || b > d.length) continue;
    let mx = 0;
    for (let i = a; i < b; i++) { const v = Math.abs(d[i]); if (v > mx) mx = v; }
    if (mx < Math.max(0.008, noise * 2.5)) continue;
    const th = Math.max(noise * 1.5, mx * 0.3);
    let idx = -1;
    for (let i = a; i < b; i++) if (Math.abs(d[i]) >= th) { idx = i; break; }
    if (idx >= 0) offs.push((s0 + idx) / sr - w);
  }
  if (offs.length < 4) return { ok: false, count: offs.length };
  offs.sort((x, y) => x - y);
  const med = offs[offs.length >> 1];
  const dev = offs.map(o => Math.abs(o - med)).sort((x, y) => x - y);
  return { ok: true, ms: Math.round(med * 1000), spreadMs: Math.round(dev[dev.length >> 1] * 1000), count: offs.length };
}

export function decodeAudio(arrayBuffer) {
  const c = getCtx();
  return new Promise((res, rej) => {
    const p = c.decodeAudioData(arrayBuffer, res, rej);
    if (p && p.then) p.then(res, rej);
  });
}

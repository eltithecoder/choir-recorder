import { $, h, esc, fmt, parseTime, uid, clamp, toast, sheet, ask, fmtBytes } from './util.js';
import * as db from './db.js';
import * as eng from './engine.js';
import { YTP, parseYouTube, ytErrorText } from './youtube.js';
import { Transport } from './transport.js';
import { segments, renderVoice, peaks, peakOf, coverage, f32toI16 } from './comp.js';
import { buildExports, makeBackup, readBackup } from './export.js';

const app = document.getElementById('app');
const COLORS = ['#ff7a8c', '#ffb547', '#3dd6b5', '#8f9bff', '#c58bff', '#7bd66b', '#ffd866', '#4cc9f0'];

const svg = p => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const I = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  play: svg('<path d="M7 4.8v14.4L19 12z" fill="currentColor"/>'),
  stop: svg('<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>'),
  rec: svg('<circle cx="12" cy="12" r="6.5" fill="currentColor" stroke="none"/>'),
  toStart: svg('<path d="M6 5v14M18 6l-9 6 9 6z"/>'),
  more: svg('<circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/>'),
  hp: svg('<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="5" height="7" rx="2"/><rect x="16" y="14" width="5" height="7" rx="2"/>'),
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  flag: svg('<path d="M6 21V4M6 4h11l-2.2 4L17 12H6"/>'),
  zin: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M8 11h6M11 8v6"/>'),
  zout: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M8 11h6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/>'),
  share: svg('<path d="M12 15V3M7.5 7.5L12 3l4.5 4.5M5 12v8h14v-8"/>'),
  download: svg('<path d="M12 3v12M7.5 10.5L12 15l4.5-4.5M5 20h14"/>'),
  upload: svg('<path d="M12 15V3M7.5 7.5L12 3l4.5 4.5M5 20h14"/>'),
  sliders: svg('<path d="M5 4v16M12 4v16M19 4v16"/><circle cx="5" cy="14" r="2" fill="currentColor"/><circle cx="12" cy="8" r="2" fill="currentColor"/><circle cx="19" cy="15" r="2" fill="currentColor"/>'),
  layers: svg('<path d="M12 4l9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/>'),
  redo: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
};

// ---------- preferences ----------
let prefs = { profiles: [{ id: 'wired', name: 'Wired headphones', ms: null }], profileId: 'wired', micId: '', leadIn: 3 };
const savePrefs = () => db.settings.set('prefs', prefs).catch(() => {});
const profile = () => prefs.profiles.find(p => p.id === prefs.profileId) || prefs.profiles[0];
const profileLabel = () => { const p = profile(); return p.name + (p.ms != null ? ` · ${p.ms} ms` : ' · not measured'); };
function latencySec() {
  const p = profile();
  if (p && p.ms != null) return p.ms / 1000;
  const c = eng.getCtx();
  return (c.outputLatency || 0) + (c.baseLatency || 0) + 0.012;
}
const songDur = s => s.source.type === 'file' ? s.source.length / s.source.sampleRate : s.end - s.start;
const defaultVoices = () => ['Soprano', 'Alto', 'Tenor', 'Bass'].map((n, i) => ({ id: uid(), name: n, color: COLORS[i], volume: 0.9, muted: false }));
async function persistStorage() { try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* */ } }

function micErr(e) {
  if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return 'Microphone access is blocked. Allow it for this site (iPhone: Settings → Apps → Safari → Microphone; Android: tap the icon left of the address → Permissions).';
  if (e && e.name === 'NotFoundError') return 'No microphone was found.';
  return 'Could not start the microphone: ' + (e && e.message || e);
}

// ---------- routing ----------
let current = null;
function go(fn, ...args) {
  if (current && current.destroy) current.destroy();
  document.querySelectorAll('.ov').forEach(o => o.remove());
  app.innerHTML = '';
  current = fn(...args) || null;
  window.scrollTo(0, 0);
}

// ---------- file download/share rows ----------
function fileRows(files) {
  return files.map((f, i) => `<div class="file"><div class="file-t"><b>${esc(f.name)}</b><small>${fmtBytes(f.blob.size)}</small></div>
    <div class="row"><button class="sm" data-share="${i}">${I.share}Share</button><a class="btn sm" data-dl="${i}" download="${esc(f.name)}">${I.download}Save</a></div></div>`).join('');
}
function bindFiles(box, files) {
  const urls = files.map(f => URL.createObjectURL(f.blob));
  box.querySelectorAll('[data-dl]').forEach(a => { a.href = urls[+a.dataset.dl]; });
  const fobjs = files.map(f => new File([f.blob], f.name, { type: f.blob.type || 'application/octet-stream' }));
  box.querySelectorAll('[data-share]').forEach(b => {
    const f = fobjs[+b.dataset.share];
    if (!(navigator.canShare && navigator.canShare({ files: [f] }))) { b.hidden = true; return; }
    b.onclick = () => navigator.share({ files: [f], title: f.name }).catch(() => {});
  });
  const all = box.querySelector('[data-shareall]');
  if (all) {
    if (fobjs.length > 1 && navigator.canShare && navigator.canShare({ files: fobjs })) {
      all.hidden = false;
      all.onclick = () => navigator.share({ files: fobjs }).catch(() => {});
    } else all.hidden = true;
  }
  return () => urls.forEach(u => URL.revokeObjectURL(u));
}

// ======================================================================
// HOME
// ======================================================================
const HERO = (() => {
  const lanes = [[[8, 112], [120, 86], [206, 146]], [[8, 150], [158, 72], [230, 122]], [[8, 82], [90, 118], [208, 144]], [[8, 128], [136, 112], [248, 104]]];
  let s = '';
  lanes.forEach((segs, i) => {
    const y = 14 + i * 32;
    segs.forEach(([x, w], k) => {
      s += `<rect x="${x}" y="${y}" width="${w - 2}" height="22" rx="5" fill="${COLORS[i]}" opacity="${k % 2 ? 0.55 : 0.9}"/>`;
      for (let b = x + 6; b < x + w - 8; b += 5) {
        const a = 3 + Math.abs(Math.sin(b * 0.37 + i) * 7);
        s += `<rect x="${b}" y="${y + 11 - a / 2}" width="2" height="${a}" rx="1" fill="#111217" opacity=".35"/>`;
      }
    });
  });
  return `<svg class="hero-art" viewBox="0 0 360 146" role="img" aria-label="Four voice lanes made of joined pieces">${s}<rect x="262" y="4" width="2.5" height="138" rx="1" fill="#fff"/></svg>`;
})();

function viewHome() {
  let alive = true;
  const el = h(`<div class="home">
    <header class="bar"><h1 class="brand">Choir Recorder</h1>
      <button class="ghost hpbtn sm" data-a="hp">${I.hp}<span>${esc(profileLabel())}</span></button></header>
    <section class="hero pad">${HERO}
      <div><h2>Record every voice in small pieces.</h2>
      <p>Sing along to the original song one section at a time. Every piece is placed on the song's own timeline and joined to the next with a tiny crossfade, so a wrong note costs you seconds, not the whole song.</p></div>
    </section>
    <div class="pad row wrap"><button class="primary big grow" data-a="new">${I.plus}New song</button>
      <label class="btn big">${I.upload}Restore backup<input type="file" hidden data-a="import"></label></div>
    <h3 class="pad sec">Your songs</h3>
    <div class="pad list"><p class="note">Loading…</p></div>
    <p class="pad note install" hidden></p>
  </div>`);
  app.append(el);
  el.querySelector('[data-a=new]').onclick = () => go(viewSetup, null, {});
  el.querySelector('[data-a=hp]').onclick = () => openSettings(() => { el.querySelector('.hpbtn span').textContent = profileLabel(); });
  el.querySelector('[data-a=import]').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { const s = await readBackup(f, uid()); toast(`Restored “${s.name}”`); renderList(); }
    catch (err) { toast(err.message || 'Could not read that file'); }
  };
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!standalone) {
    const ins = el.querySelector('.install');
    ins.hidden = false;
    ins.innerHTML = '<b>Tip:</b> add this app to your home screen so it opens full-screen and your recordings are kept safe. iPhone: Safari → Share → <i>Add to Home Screen</i>. Android: Chrome → ⋮ → <i>Add to Home screen</i>.';
  }
  renderList();
  async function renderList() {
    const list = await db.songs.all();
    if (!alive) return;
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    const box = el.querySelector('.list');
    if (!list.length) {
      box.innerHTML = `<div class="empty card"><p>No songs yet. Tap <b>New song</b>, paste a YouTube link or pick an audio file, and set where your song starts and ends.</p></div>`;
      return;
    }
    box.innerHTML = list.map(s => {
      const d = songDur(s);
      const bars = s.voices.map(v => {
        const pct = Math.round(100 * Math.min(1, coverage(s.takes.filter(t => t.voiceId === v.id)) / d));
        return `<span class="cov" title="${esc(v.name)}: ${pct}% recorded"><span style="width:${pct}%;background:${v.color}"></span></span>`;
      }).join('');
      return `<button class="songcard" data-id="${esc(s.id)}"><span class="sc-t">${esc(s.name)}</span>
        <span class="sc-m">${s.source.type === 'youtube' ? 'YouTube' : 'Audio file'} · ${fmt(d, 0)} · ${s.voices.map(v => esc(v.name[0])).join('')}</span>
        <span class="covs">${bars}</span></button>`;
    }).join('');
    box.querySelectorAll('.songcard').forEach(b => { b.onclick = () => go(viewStudio, b.dataset.id); });
  }
  return { destroy() { alive = false; } };
}

// ======================================================================
// SETTINGS: headphones + microphone
// ======================================================================
function openSettings(onChange) {
  sheet({
    title: 'Headphones & microphone',
    body: `<p class="note">Wired headphones work best. With Bluetooth headphones, most phones switch to the headset's own microphone in low “phone call” quality as soon as the microphone turns on, and they add a long delay. If you use them anyway, measure their delay here.</p>
      <h3>Headphones you're using</h3><div class="profiles"></div>
      <div class="row"><input name="pname" placeholder="Add headphones, e.g. AirPods" maxlength="30"><button data-a="addp">Add</button></div>
      <h3>Microphone</h3><select name="mic"></select><p class="note mic-note"></p>`,
    onMount(b) {
      const renderProfiles = () => {
        b.querySelector('.profiles').innerHTML = prefs.profiles.map(p => `<div class="prof">
          <label class="check grow"><input type="radio" name="prof" value="${esc(p.id)}" ${p.id === prefs.profileId ? 'checked' : ''}><span><b>${esc(p.name)}</b><small>${p.ms != null ? 'Delay ' + p.ms + ' ms' : 'Delay not measured yet'}</small></span></label>
          <button class="sm" data-cal="${esc(p.id)}">Measure</button>
          ${prefs.profiles.length > 1 ? `<button class="icon ghost" data-delp="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${I.trash}</button>` : ''}</div>`).join('');
        b.querySelectorAll('[name=prof]').forEach(r => { r.onchange = () => { prefs.profileId = r.value; savePrefs(); onChange && onChange('profile'); }; });
        b.querySelectorAll('[data-cal]').forEach(x => { x.onclick = () => { const p = prefs.profiles.find(q => q.id === x.dataset.cal); prefs.profileId = p.id; savePrefs(); openCalibration(p, n => { renderProfiles(); onChange && onChange(n ? 'takes' : 'profile'); }); }; });
        b.querySelectorAll('[data-delp]').forEach(x => {
          x.onclick = () => {
            prefs.profiles = prefs.profiles.filter(q => q.id !== x.dataset.delp);
            if (!prefs.profiles.some(q => q.id === prefs.profileId)) prefs.profileId = prefs.profiles[0].id;
            savePrefs(); renderProfiles(); onChange && onChange('profile');
          };
        });
      };
      renderProfiles();
      b.querySelector('[data-a=addp]').onclick = () => {
        const inp = b.querySelector('[name=pname]');
        const name = inp.value.trim();
        if (!name) { inp.focus(); return; }
        const p = { id: uid(), name, ms: null };
        prefs.profiles.push(p);
        prefs.profileId = p.id;
        inp.value = '';
        savePrefs(); renderProfiles(); onChange && onChange('profile');
      };
      const sel = b.querySelector('[name=mic]');
      eng.listMics().then(mics => {
        const named = mics.some(m => m.label && !/^Microphone \d+$/.test(m.label));
        sel.innerHTML = `<option value="">Phone's default microphone</option>` + mics.filter(m => m.id && m.id !== 'default').map(m => `<option value="${esc(m.id)}" ${m.id === prefs.micId ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
        b.querySelector('.mic-note').textContent = named ? '' : 'Turn the microphone on once (in a song) to see the names of all microphones.';
      });
      sel.onchange = async () => {
        prefs.micId = sel.value;
        savePrefs();
        if (eng.micOn()) {
          eng.disableMic();
          try { await eng.enableMic(prefs.micId); } catch (e) { toast(micErr(e)); }
        }
        onChange && onChange('mic');
      };
    }
  });
}

async function applyCalibration(p, ms) {
  p.ms = ms;
  await savePrefs();
  let n = 0;
  for (const s of await db.songs.all()) {
    let changed = false;
    for (const t of s.takes) {
      if (t.profileId === p.id && t.latencyMs != null && t.latencyMs !== ms) {
        t.anchor += (t.latencyMs - ms) / 1000;
        t.latencyMs = ms;
        changed = true; n++;
      }
    }
    if (changed) await db.songs.put(s);
  }
  return n;
}

function openCalibration(p, after) {
  let result = null;
  sheet({
    title: 'Measure delay: ' + p.name,
    body: `<ol class="steps"><li>Put on <b>${esc(p.name)}</b>, volume up a little.</li>
      <li>You'll hear 10 clicks. From the <b>3rd click</b>, say a short, sharp “ta” exactly on each click.</li>
      <li>Hold the phone the way you will when recording.</li></ol>
      <div class="dots">${'<i></i>'.repeat(10)}</div>
      <p class="cal-res" aria-live="polite"></p>
      <div class="row end"><button data-a="save" class="primary" hidden>Save</button><button class="primary" data-a="go">Start</button></div>`,
    onMount(b, close) {
      const goBtn = b.querySelector('[data-a=go]'), saveBtn = b.querySelector('[data-a=save]'), res = b.querySelector('.cal-res');
      const dots = [...b.querySelectorAll('.dots i')];
      goBtn.onclick = async () => {
        eng.unlock();
        try { await eng.enableMic(prefs.micId); } catch (e) { res.textContent = micErr(e); return; }
        dots.forEach(d => { d.className = ''; });
        goBtn.disabled = true; saveBtn.hidden = true; goBtn.classList.add('primary');
        res.textContent = 'Listen…';
        try {
          const r = await eng.measureDelay({ onClick: i => dots[i].classList.add(i < 2 ? 'pre' : 'on') });
          if (!r.ok) res.textContent = `I could only hear ${r.count} of 8 “ta”s. Try again, a little louder and close to the phone.`;
          else {
            result = r;
            res.innerHTML = `Delay: <b>${r.ms} ms</b> (spread ±${r.spreadMs} ms) ${r.spreadMs <= 20 ? '— consistent, good.' : '— a bit uneven; try once more for a better number.'}`;
            saveBtn.hidden = false; goBtn.classList.remove('primary');
          }
        } catch (e) { res.textContent = e.message; }
        goBtn.disabled = false;
        goBtn.textContent = 'Try again';
      };
      saveBtn.onclick = async () => {
        const n = await applyCalibration(p, result.ms);
        close();
        toast(n ? `Saved. ${n} earlier take${n === 1 ? '' : 's'} with these headphones were re-aligned.` : 'Saved.');
        after && after(n);
      };
    },
    onClose() { if (!(current && current.keepMic)) eng.disableMic(); }
  });
}

// ======================================================================
// SETUP (new song / edit song)
// ======================================================================
class BufPlayer {
  constructor(buf) { this.buf = buf; this.pos = 0; this.playing = false; }
  play() {
    const c = eng.getCtx();
    const s = c.createBufferSource();
    s.buffer = this.buf; s.connect(c.destination);
    this.when = c.currentTime + 0.05;
    s.start(this.when, this.pos);
    s.onended = () => { if (this.src === s && this.playing) { this.pos = this.time(); this.playing = false; } };
    this.src = s; this.playing = true;
  }
  pause() { if (!this.playing) return; this.pos = this.time(); this.playing = false; try { this.src.stop(); } catch (e) { /* */ } }
  seek(t) { const was = this.playing; if (was) this.pause(); this.pos = clamp(t, 0, this.buf.duration); if (was) this.play(); }
  time() { return this.playing ? Math.min(this.buf.duration, this.pos + Math.max(0, eng.heardNow() - this.when)) : this.pos; }
  duration() { return this.buf.duration; }
  destroy() { this.pause(); }
}

function viewSetup(existing, preset = {}) {
  const ed = !!existing;
  const st = {
    type: ed ? existing.source.type : (preset.type || 'youtube'),
    start: ed ? existing.start : (preset.start || 0),
    end: ed ? existing.end : (preset.end ?? null),
    voices: (ed ? existing.voices : defaultVoices()).map(v => ({ ...v })),
    player: null, buf: null, fileName: '', vid: ed && existing.source.videoId || null,
    url: ed ? (existing.source.url || '') : (preset.url || ''),
    srcDur: 0, raf: 0, stopAt: null, alive: true, dragging: false
  };
  const el = h(`<div class="setup">
    <header class="bar"><button class="icon ghost" data-a="back" aria-label="Back">${I.back}</button><h1>${ed ? 'Edit song' : 'New song'}</h1></header>
    <div class="pad stack">
      <label class="field"><span>Song name</span><input name="name" maxlength="80" placeholder="e.g. Chorale “Wachet auf”"></label>
      <div class="seg" role="tablist" ${ed ? 'hidden' : ''}><button data-src="youtube" role="tab">YouTube link</button><button data-src="file" role="tab">Audio file</button></div>
      <div class="src-yt stack">
        <label class="field"><span>YouTube link</span><span class="row"><input name="url" inputmode="url" autocomplete="off" placeholder="https://youtu.be/…"><button data-a="load">Load</button></span></label>
      </div>
      <div class="src-file stack" hidden>
        <label class="field"><span>Audio file (MP3, M4A, WAV…)</span><input type="file" accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac,.opus"></label>
        <p class="note">With a file, timing is exact and the song itself can be mixed into the practice tracks.</p>
      </div>
      <p class="msg" hidden></p>
      <div class="player-box card stack" hidden>
        <div class="ytbox" hidden><div></div></div>
        <canvas class="filewave" hidden></canvas>
        <div class="ptime"><b class="cur">0:00.0</b><span>/ <span class="tot">–</span></span></div>
        <input type="range" class="scrub" min="0" max="1" step="0.1" value="0" aria-label="Position">
        <div class="ptrans"><button data-j="-5">−5 s</button><button data-j="-1">−1 s</button><button class="primary icon round" data-a="pp" aria-label="Play or pause">${I.play}</button><button data-j="1">+1 s</button><button data-j="5">+5 s</button></div>
        <p class="note">Is this a long video with several songs (a whole cantata)? Find where your song starts and ends and set them here.</p>
        <div class="rangegrid">
          <span class="lbl">Start</span><input name="start" inputmode="decimal" aria-label="Start time"><button class="sm" data-set="start">Use current</button><button class="sm" data-prev="start">${I.play}Check</button>
          <span class="lbl">End</span><input name="end" inputmode="decimal" aria-label="End time"><button class="sm" data-set="end">Use current</button><button class="sm" data-prev="end">${I.play}Check</button>
        </div>
        <p class="len note"></p>
      </div>
      <div class="card stack"><h3>Voices</h3><div class="vlist"></div><button data-a="addv">${I.plus}Add voice</button></div>
      <button class="primary big" data-a="save">${ed ? 'Save changes' : 'Create song'}</button>
    </div></div>`);
  app.append(el);
  const q = s => el.querySelector(s);
  q('[name=name]').value = ed ? existing.name : (preset.name || '');
  q('[name=url]').value = st.url;
  const msg = (t, ok) => { const m = q('.msg'); m.hidden = !t; m.textContent = t || ''; m.classList.toggle('ok', !!ok); };

  q('[data-a=back]').onclick = () => (ed ? go(viewStudio, existing.id) : go(viewHome));
  el.querySelectorAll('[data-src]').forEach(b => { b.onclick = () => setType(b.dataset.src); });
  function setType(t) {
    st.type = t;
    el.querySelectorAll('[data-src]').forEach(b => { b.classList.toggle('on', b.dataset.src === t); b.setAttribute('aria-selected', b.dataset.src === t); });
    q('.src-yt').hidden = t !== 'youtube';
    q('.src-file').hidden = t !== 'file' || ed;
    if (!ed) { destroyPlayer(); q('.player-box').hidden = true; msg(''); }
  }
  setType(st.type);

  // ----- voices editor -----
  function renderVoiceEditor() {
    q('.vlist').innerHTML = st.voices.map((v, i) => `<div class="vrow"><span class="dot" style="background:${v.color}"></span>
      <input value="${esc(v.name)}" data-i="${i}" maxlength="24" aria-label="Voice ${i + 1} name">
      <button class="icon ghost" data-del="${i}" aria-label="Remove ${esc(v.name)}" ${st.voices.length <= 1 ? 'disabled' : ''}>${I.trash}</button></div>`).join('');
    el.querySelectorAll('.vrow input').forEach(inp => { inp.oninput = () => { st.voices[+inp.dataset.i].name = inp.value; }; });
    el.querySelectorAll('[data-del]').forEach(b => { b.onclick = () => { st.voices.splice(+b.dataset.del, 1); renderVoiceEditor(); }; });
    q('[data-a=addv]').disabled = st.voices.length >= 8;
  }
  renderVoiceEditor();
  q('[data-a=addv]').onclick = () => {
    const used = new Set(st.voices.map(v => v.color));
    st.voices.push({ id: uid(), name: 'Voice ' + (st.voices.length + 1), color: COLORS.find(c => !used.has(c)) || COLORS[st.voices.length % 8], volume: 0.9, muted: false });
    renderVoiceEditor();
  };

  // ----- range fields -----
  const fillRange = () => {
    q('[name=start]').value = fmt(st.start, 1);
    q('[name=end]').value = st.end != null ? fmt(st.end, 1) : '';
    q('.len').textContent = st.end != null && st.end > st.start ? `Song length: ${fmt(st.end - st.start)}` : '';
    drawFileWave();
  };
  ['start', 'end'].forEach(k => {
    q(`[name=${k}]`).onchange = () => {
      const v = parseTime(q(`[name=${k}]`).value);
      if (isFinite(v)) st[k] = clamp(v, 0, st.srcDur || v);
      fillRange();
    };
  });
  el.querySelectorAll('[data-set]').forEach(b => { b.onclick = () => { if (!st.player) return; st[b.dataset.set] = Math.round(st.player.time() * 10) / 10; fillRange(); }; });
  el.querySelectorAll('[data-prev]').forEach(b => {
    b.onclick = () => {
      if (!st.player) return;
      eng.unlock();
      if (b.dataset.prev === 'start') { st.player.seek(st.start); st.stopAt = null; }
      else { st.player.seek(Math.max(0, (st.end ?? 0) - 4)); st.stopAt = st.end; }
      st.player.play();
    };
  });
  el.querySelectorAll('[data-j]').forEach(b => { b.onclick = () => { if (st.player) st.player.seek(clamp(st.player.time() + +b.dataset.j, 0, st.srcDur || 1e9)); }; });
  q('[data-a=pp]').onclick = () => {
    if (!st.player) return;
    eng.unlock();
    st.stopAt = null;
    if (isPlaying()) st.player.pause(); else st.player.play();
  };
  const scrub = q('.scrub');
  scrub.addEventListener('pointerdown', () => { st.dragging = true; });
  scrub.addEventListener('input', () => { q('.cur').textContent = fmt(+scrub.value); });
  scrub.addEventListener('change', () => { st.dragging = false; if (st.player) st.player.seek(+scrub.value); });
  const isPlaying = () => st.player && (st.player instanceof BufPlayer ? st.player.playing : st.player.state() === 1);

  function loop() {
    if (!st.alive) return;
    if (st.player) {
      const t = st.player.time();
      if (!st.dragging) { q('.cur').textContent = fmt(t); scrub.value = t; }
      if (st.stopAt != null && t >= st.stopAt && isPlaying()) { st.player.pause(); st.stopAt = null; }
      q('[data-a=pp]').innerHTML = isPlaying() ? I.stop : I.play;
      if (!st.srcDur && st.player.duration() > 0) onDuration(st.player.duration());
    }
    st.raf = requestAnimationFrame(loop);
  }
  st.raf = requestAnimationFrame(loop);

  function onDuration(d) {
    st.srcDur = d;
    scrub.max = d;
    q('.tot').textContent = fmt(d, 0);
    if (st.end == null || st.end > d) st.end = d;
    fillRange();
  }
  function destroyPlayer() {
    if (st.player) st.player.destroy();
    st.player = null; st.srcDur = 0;
    q('.ytbox').innerHTML = '<div></div>';
  }

  // ----- YouTube -----
  async function loadYouTube() {
    const p = parseYouTube(q('[name=url]').value);
    if (!p) { msg("That doesn't look like a YouTube link."); return; }
    msg('Loading YouTube…', true);
    const changed = p.id !== st.vid;
    st.vid = p.id;
    st.url = q('[name=url]').value.trim();
    if (!ed && changed && !preset.start) { st.start = p.t || 0; st.end = null; }
    destroyPlayer();
    q('.player-box').hidden = false;
    q('.ytbox').hidden = false;
    q('.filewave').hidden = true;
    try {
      st.player = await YTP.create(q('.ytbox div'), p.id, { controls: 1, start: st.start, onError: code => msg(ytErrorText(code)) });
      if (!st.alive) { st.player.destroy(); return; }
      msg('');
      fillRange();
    } catch (e) { msg(e.message); }
  }
  q('[data-a=load]').onclick = loadYouTube;
  q('[name=url]').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); loadYouTube(); } });
  q('[name=url]').addEventListener('paste', () => setTimeout(() => { if (parseYouTube(q('[name=url]').value)) loadYouTube(); }, 50));

  // ----- audio file -----
  q('.src-file input').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    msg(f.size > 120e6 ? 'This is a big file; loading may take a while or fail on a phone…' : 'Loading audio…', true);
    try {
      eng.unlock();
      const buf = await eng.decodeAudio(await f.arrayBuffer());
      destroyPlayer();
      st.buf = buf; st.fileName = f.name; st.start = 0; st.end = null;
      if (!q('[name=name]').value.trim()) q('[name=name]').value = f.name.replace(/\.[^.]+$/, '');
      st.player = new BufPlayer(buf);
      q('.player-box').hidden = false; q('.ytbox').hidden = true; q('.filewave').hidden = false;
      onDuration(buf.duration);
      msg('');
    } catch (err) { msg('This file could not be opened. Try an MP3, M4A or WAV file.'); }
  };
  let wavePeaks = null;
  function drawFileWave() {
    const cv = q('.filewave');
    if (!st.buf || cv.hidden) return;
    if (!wavePeaks) wavePeaks = peaks(st.buf.getChannelData(0), st.buf.sampleRate, 20);
    const w = cv.clientWidth || 300, H = 56, dpr = Math.min(3, devicePixelRatio || 1);
    cv.width = w * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, H);
    const d = st.buf.duration;
    const sx = st.start / d * w, ex = (st.end ?? d) / d * w;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(x / w * wavePeaks.length), b = Math.max(a + 1, Math.floor((x + 1) / w * wavePeaks.length));
      let m = 0;
      for (let i = a; i < b; i++) m = Math.max(m, wavePeaks[i]);
      const hh = Math.max(0.5, Math.pow(m, 0.6) * (H / 2 - 2));
      g.fillStyle = x >= sx && x <= ex ? '#eef0f6' : '#4a4f5e';
      g.fillRect(x, H / 2 - hh, 1, hh * 2);
    }
  }

  if (ed) {
    if (existing.source.type === 'youtube') loadYouTube();
    else msg(`This song uses the audio file “${existing.source.fileName}”. Its start and end can't be changed any more, but the name and voices can.`, true);
  } else if (st.type === 'youtube' && st.url) loadYouTube();

  // ----- save -----
  q('[data-a=save]').onclick = async () => {
    const btn = q('[data-a=save]');
    const name = q('[name=name]').value.trim() || 'Untitled song';
    const voices = st.voices.map(v => ({ ...v, name: v.name.trim() || 'Voice' }));
    if (!ed && st.type === 'youtube' && (!st.vid || !st.player)) { msg('Paste a YouTube link and tap Load first.'); return; }
    if (!ed && st.type === 'file' && !st.buf) { msg('Choose an audio file first.'); return; }
    const rangeEditable = !ed || existing.source.type === 'youtube';
    if (rangeEditable && !(st.end > st.start + 1)) { msg('The end has to be at least a second after the start.'); return; }
    btn.disabled = true;
    try {
      if (!ed) {
        const id = uid();
        const song = { id, name, createdAt: Date.now(), updatedAt: Date.now(), start: st.start, end: st.end, marks: [], voices, takes: [], songVolume: 0.8, guideSelf: false, leadIn: prefs.leadIn };
        if (st.type === 'youtube') song.source = { type: 'youtube', videoId: st.vid, url: st.url };
        else {
          const ch = Math.min(2, st.buf.numberOfChannels), sr = st.buf.sampleRate;
          const a = Math.round(st.start * sr), b = Math.min(st.buf.length, Math.round(st.end * sr));
          const len = b - a, i16 = new Int16Array(len * ch);
          for (let k = 0; k < ch; k++) {
            const d = st.buf.getChannelData(k);
            for (let i = 0; i < len; i++) { const s = Math.max(-1, Math.min(1, d[a + i])); i16[i * ch + k] = s < 0 ? s * 32768 : s * 32767; }
          }
          await db.blobs.put(db.songKey(id), i16.buffer);
          song.source = { type: 'file', fileName: st.fileName, sampleRate: sr, channels: ch, length: len };
        }
        await db.songs.put(song);
        persistStorage();
        go(viewStudio, id);
        return;
      }
      const song = existing;
      const keep = new Set(voices.map(v => v.id));
      const lostVoice = song.takes.filter(t => !keep.has(t.voiceId));
      let d = 0, nd = 0, lostRange = [];
      const rangeChanged = song.source.type === 'youtube' && (Math.abs(st.start - song.start) > 1e-3 || Math.abs(st.end - song.end) > 1e-3);
      if (rangeChanged) {
        d = st.start - song.start; nd = st.end - st.start;
        lostRange = song.takes.filter(t => keep.has(t.voiceId) && (Math.min(nd, t.regionEnd - d) - Math.max(0, t.regionStart - d) < 0.2));
      }
      const lost = lostVoice.length + lostRange.length;
      if (lost && !(await ask({ title: 'Delete takes?', text: `${lost} take${lost === 1 ? '' : 's'} will be deleted because ${lostVoice.length ? 'their voice was removed' : ''}${lostVoice.length && lostRange.length ? ' or ' : ''}${lostRange.length ? 'they fall outside the new start/end' : ''}.`, ok: 'Delete and save', danger: true }))) { btn.disabled = false; return; }
      for (const t of [...lostVoice, ...lostRange]) await db.blobs.del(db.takeKey(song.id, t.id));
      const gone = new Set([...lostVoice, ...lostRange].map(t => t.id));
      song.takes = song.takes.filter(t => !gone.has(t.id));
      if (rangeChanged) {
        song.marks = song.marks.map(m => ({ ...m, t: m.t - d })).filter(m => m.t > 0.05 && m.t < nd - 0.05);
        for (const t of song.takes) { t.anchor -= d; t.regionStart = Math.max(0, t.regionStart - d); t.regionEnd = Math.min(nd, t.regionEnd - d); }
        song.start = st.start; song.end = st.end;
      }
      song.name = name; song.voices = voices; song.updatedAt = Date.now();
      await db.songs.put(song);
      go(viewStudio, song.id);
    } catch (e) {
      msg('Could not save: ' + e.message);
      btn.disabled = false;
    }
  };

  return { destroy() { st.alive = false; cancelAnimationFrame(st.raf); destroyPlayer(); } };
}

// ======================================================================
// STUDIO
// ======================================================================
const R = 24, SL = 30, LH = 34, G = 4;

function viewStudio(songId) {
  const S = { alive: true, pcm: new Map(), comps: new Map(), pps: 10, sel: [0, 0], playhead: 0, markSel: null, recording: false, pending: null, override: null };
  const el = h(`<div class="studio"><header class="bar"><button class="icon ghost" data-a="back" aria-label="Back">${I.back}</button><h1>Loading…</h1></header></div>`);
  app.append(el);
  el.querySelector('[data-a=back]').onclick = () => go(viewHome);
  let offLevel = null, wake = null, drawQueued = false, song = null;

  const onVis = () => { if (document.hidden && S.tr && S.tr.playing) S.tr.stop('user'); };
  const onResize = () => { if (S.sc) { S.pps = Math.max(S.pps, fitPps()); layout(); } };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('resize', onResize);

  const view = {
    keepMic: true,
    destroy() {
      S.alive = false;
      if (S.tr) S.tr.stop('leave');
      if (S.yt) S.yt.destroy();
      offLevel && offLevel();
      eng.disableMic();
      releaseWake();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', onResize);
    }
  };
  init().catch(e => { console.error(e); if (S.alive) { toast('Could not open this song: ' + e.message, 6000); go(viewHome); } });
  return view;

  async function init() {
    song = await db.songs.get(songId);
    if (!song) { toast('Song not found'); go(viewHome); return; }
    S.song = song;
    S.dur = songDur(song);
    const c = eng.getCtx();
    S.sr = c.sampleRate;
    S.isYT = song.source.type === 'youtube';
    song.marks = song.marks || [];
    if (song.leadIn == null) song.leadIn = prefs.leadIn;
    if (song.songVolume == null) song.songVolume = 0.8;
    if (!S.isYT) {
      const ab = await db.blobs.get(db.songKey(song.id));
      if (!ab) throw new Error('the song audio is missing');
      const i16 = new Int16Array(ab), ch = song.source.channels, len = Math.floor(i16.length / ch);
      const b = c.createBuffer(ch, len, song.source.sampleRate);
      for (let k = 0; k < ch; k++) { const d = b.getChannelData(k); for (let i = 0, j = k; i < len; i++, j += ch) d[i] = i16[j] / 32768; }
      S.songBuf = b;
      const p0 = peaks(b.getChannelData(0), b.sampleRate);
      if (ch > 1) { const p1 = peaks(b.getChannelData(1), b.sampleRate); for (let i = 0; i < p0.length; i++) p0[i] = Math.max(p0[i], p1[i] || 0); }
      S.songPeaks = p0;
    }
    for (const t of song.takes) {
      const ab = await db.blobs.get(db.takeKey(song.id, t.id));
      if (ab) S.pcm.set(t.id, new Int16Array(ab));
    }
    song.voices.forEach(v => recomp(v.id));
    S.sel = [0, S.dur];
    S.voiceId = song.voices[0].id;
    if (!S.alive) return;
    build();
  }

  // ----- data helpers -----
  function save() {
    song.updatedAt = Date.now();
    S.saveP = (S.saveP || Promise.resolve()).then(() => db.songs.put(song)).catch(e => toast('Could not save: ' + e.message));
    return S.saveP;
  }
  function voiceOf(id) { return song.voices.find(v => v.id === id); }
  function renderComp(vid, boostId) {
    let takes = song.takes.filter(t => t.voiceId === vid && S.pcm.has(t.id));
    if (!takes.length) return null;
    if (boostId) takes = takes.map(t => (t.id === boostId ? { ...t, rank: Infinity } : t));
    const c = eng.getCtx();
    const buf = c.createBuffer(1, Math.max(1, Math.ceil(S.dur * S.sr)), S.sr);
    renderVoice(takes, S.pcm, S.dur, S.sr, buf.getChannelData(0));
    return { buf, takes };
  }
  function recomp(vid) {
    const r = renderComp(vid);
    if (!r) { S.comps.delete(vid); return; }
    S.comps.set(vid, { buf: r.buf, peaks: peaks(r.buf.getChannelData(0), S.sr), segs: segments(r.takes, S.dur) });
  }
  function getGuides(exclude) {
    return song.voices.filter(v => v.id !== exclude && !v.muted).map(v => {
      const b = S.override && S.override.vid === v.id ? S.override.buf : S.comps.get(v.id)?.buf;
      return b ? { vid: v.id, buf: b, gain: v.volume } : null;
    }).filter(Boolean);
  }
  function sections() {
    const pts = [0, ...song.marks.map(m => m.t).filter(t => t > 0 && t < S.dur).sort((a, b) => a - b), S.dur];
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) out.push({ s: pts[i], e: pts[i + 1] });
    return out;
  }
  function overlapIdx(s, e) {
    const secs = sections();
    let a = -1, b = -1;
    secs.forEach((x, i) => { if (x.e > s + 1e-3 && x.s < e - 1e-3) { if (a < 0) a = i; b = i; } });
    return [a, b, secs];
  }
  function rangeName(s, e) {
    if (s <= 0.001 && e >= S.dur - 0.001) return 'whole song';
    const [a, b] = overlapIdx(s, e);
    return a === b ? `section ${a + 1}` : `sections ${a + 1}–${b + 1}`;
  }
  function cap(s) { return s[0].toUpperCase() + s.slice(1); }

  // ----- build UI -----
  function build() {
    el.innerHTML = `
    <header class="bar"><button class="icon ghost" data-a="back" aria-label="Back to songs">${I.back}</button><h1>${esc(song.name)}</h1>
      <button class="icon ghost" data-a="hp" aria-label="Headphones and microphone">${I.hp}</button><button class="icon ghost" data-a="menu" aria-label="Song menu">${I.more}</button></header>
    ${S.isYT ? `<div class="ytwrap pad"><div class="ytbox"><div></div></div><p class="ytnote note" hidden></p></div>` : ''}
    <div class="transport pad">
      <div class="clock"><b class="now">0:00.0</b><span>/ ${fmt(S.dur)}</span></div>
      <div class="tbtns">
        <button class="icon" data-a="home" aria-label="Go to start of selection">${I.toStart}</button>
        <button class="icon primary round" data-a="play" aria-label="Play">${I.play}</button>
        <button data-a="mark">${I.flag}<span>Mark</span></button>
        <span class="zoom"><button class="icon ghost" data-a="zout" aria-label="Zoom out">${I.zout}</button><button class="icon ghost" data-a="zin" aria-label="Zoom in">${I.zin}</button></span>
      </div>
    </div>
    <div class="tl"><div class="tl-scroll"><div class="tl-inner"><canvas></canvas><div class="ph"></div></div></div></div>
    <div class="pad selbar"><span class="sel-l"></span><button class="ghost sm" data-a="whole">Whole song</button></div>
    <div class="pad markbar card" hidden><span class="mk-l"></span>
      <div class="row wrap"><button class="sm" data-mn="-0.5">−0.5 s</button><button class="sm" data-mn="-0.05">−0.05</button><button class="sm" data-mn="0.05">+0.05</button><button class="sm" data-mn="0.5">+0.5 s</button><button class="sm" data-a="mkph">To playhead</button><button class="sm danger" data-a="mkdel">${I.trash}Delete</button></div></div>
    <div class="pad voices" role="radiogroup" aria-label="Voice to record"></div>
    <div class="pad"><div class="recpanel card">
      <div class="microw"><button class="micbtn" data-a="mic">${I.mic}<span>Turn on microphone</span></button><div class="meter" aria-hidden="true"><i></i></div></div>
      <button class="recbtn" data-a="rec">${I.rec}<span>Record</span></button>
      <p class="rstat" aria-live="polite"></p>
    </div></div>
    <nav class="pad tabs"><button data-a="mixer">${I.sliders}Mixer</button><button data-a="takes">${I.layers}Takes</button><button data-a="export">${I.share}Export</button></nav>
    <details class="pad howto" ${song.takes.length ? '' : 'open'}><summary>How it works</summary><ol>
      <li>Play the song and tap <b>Mark</b> at the start of each phrase (a breath is the best spot). This splits the song into numbered sections.</li>
      <li>Pick a voice, tap a section on the timeline (tap a second one to select everything in between), then <b>Record</b>. The song starts ${song.leadIn} seconds early so you can find your note.</li>
      <li>Wrong note? Record that section again. The newest take wins and the joins are crossfaded for you. Old takes stay under <b>Takes</b>.</li>
      <li>When the voices are done, <b>Export</b> makes the files for the choir.</li>
      <li>Wear headphones, so the song doesn't end up in your recording.</li></ol></details>`;
    const on = (a, f) => { el.querySelector(`[data-a=${a}]`).onclick = f; };
    on('back', () => go(viewHome));
    on('hp', () => openSettings(kind => { if (kind === 'takes') go(viewStudio, song.id); else updateMicUI(); }));
    on('menu', openMenu);
    on('play', () => {
      if (S.tr.playing) { S.tr.stop('user'); return; }
      eng.unlock();
      if (S.isYT && !S.yt) { toast('YouTube is still loading…'); return; }
      S.tr.play(S.playhead >= S.dur - 0.05 ? 0 : S.playhead);
      setPlayIcon(true);
    });
    on('home', () => {
      const t = Math.abs(S.playhead - S.sel[0]) < 0.05 ? 0 : S.sel[0];
      seek(t);
    });
    on('mark', () => addMark(S.tr.playing ? S.tr.now() : S.playhead));
    on('zin', () => zoom(1.7));
    on('zout', () => zoom(1 / 1.7));
    on('whole', () => { S.sel = [0, S.dur]; if (!S.tr.playing) S.playhead = 0; refreshSel(); });
    on('mic', () => { eng.unlock(); micToggle(); });
    on('rec', startRecording);
    on('mixer', openMixer);
    on('takes', openTakes);
    on('export', openExport);
    on('mkph', () => { const m = song.marks.find(x => x.id === S.markSel); if (m) moveMark(m, S.playhead); });
    on('mkdel', () => {
      song.marks = song.marks.filter(x => x.id !== S.markSel);
      S.markSel = null; save(); refreshSel();
    });
    el.querySelectorAll('[data-mn]').forEach(b => { b.onclick = () => { const m = song.marks.find(x => x.id === S.markSel); if (m) moveMark(m, m.t + +b.dataset.mn); }; });

    S.tr = new Transport({
      dur: S.dur, start: song.start || 0, songBuf: S.songBuf || null, yt: null,
      songVolume: () => song.songVolume, getGuides, onTick, onStop
    });

    // timeline
    S.sc = el.querySelector('.tl-scroll');
    S.inner = el.querySelector('.tl-inner');
    S.cv = el.querySelector('canvas');
    S.ph = el.querySelector('.ph');
    S.H = R + SL + G + song.voices.length * (LH + G);
    S.inner.style.height = S.H + 'px';
    S.ph.style.height = S.H + 'px';
    S.pps = fitPps();
    S.sc.addEventListener('scroll', queueDraw, { passive: true });
    let down = null;
    S.cv.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
    S.cv.addEventListener('pointercancel', () => { down = null; });
    S.cv.addEventListener('pointerup', e => {
      if (!down) return;
      const moved = Math.abs(e.clientX - down.x) > 8 || Math.abs(e.clientY - down.y) > 8;
      down = null;
      if (moved) return;
      const r = S.cv.getBoundingClientRect();
      onTap(e.clientX - r.left, e.clientY - r.top);
    });

    offLevel = eng.onLevel(p => {
      const m = el.querySelector('.meter');
      if (!m) return;
      m.firstElementChild.style.transform = `scaleX(${Math.min(1, Math.sqrt(p)).toFixed(3)})`;
      m.classList.toggle('clip', p > 0.98);
    });

    renderVoices();
    refreshSel();
    updateMicUI();
    updateRecUI();
    layout();
    refreshTime();

    if (S.isYT) {
      const box = el.querySelector('.ytbox div');
      YTP.create(box, song.source.videoId, {
        controls: 0, start: song.start,
        onState: st => {
          if (st === 1 && S.tr && !S.tr.playing && S.yt) S.yt.pause();
          if (st === 1) ytNote('');
        },
        onError: code => ytNote(ytErrorText(code))
      }).then(p => {
        if (!S.alive) { p.destroy(); return; }
        S.yt = p;
        S.tr.o.yt = p;
      }).catch(e => ytNote(e.message));
    }
  }

  function ytNote(t) {
    const n = el.querySelector('.ytnote');
    if (!n) return;
    n.hidden = !t;
    n.textContent = t;
  }

  // ----- timeline geometry & drawing -----
  function fitPps() { return Math.max(0.05, ((S.sc ? S.sc.clientWidth : 360) - 2) / S.dur); }
  function layout() {
    const w = S.sc.clientWidth;
    S.inner.style.width = Math.max(w, Math.ceil(S.dur * S.pps) + 2) + 'px';
    placePlayhead();
    draw();
  }
  function zoom(f) {
    const w = S.sc.clientWidth;
    let ax = S.playhead * S.pps - S.sc.scrollLeft;
    if (ax < 0 || ax > w) ax = w / 2;
    S.pps = clamp(S.pps * f, fitPps(), 260);
    layout();
    S.sc.scrollLeft = S.playhead * S.pps - ax;
    draw();
  }
  function queueDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => { drawQueued = false; draw(); });
  }
  function placePlayhead() {
    if (!S.ph) return;
    S.ph.style.transform = `translateX(${(S.playhead * S.pps).toFixed(1)}px)`;
    S.ph.classList.toggle('rec', S.recording);
  }
  function drawWave(g, pk, y, hgt, color, x0, w) {
    if (!pk) return;
    const mid = y + hgt / 2, amp = hgt / 2 - 3, pps = S.pps;
    g.fillStyle = color;
    for (let px = 0; px < w; px++) {
      const ta = (px + x0) / pps, tb = (px + 1 + x0) / pps;
      if (ta >= S.dur) break;
      const ia = Math.floor(ta * 50), ib = Math.max(ia + 1, Math.ceil(tb * 50));
      let m = 0;
      for (let i = ia; i < ib && i < pk.length; i++) if (pk[i] > m) m = pk[i];
      if (m < 0.002) continue;
      const hh = Math.max(0.6, Math.pow(Math.min(1, m), 0.6) * amp);
      g.fillRect(px, mid - hh, 1, hh * 2);
    }
  }
  function draw() {
    if (!S.cv || !S.alive) return;
    const w = S.sc.clientWidth, H = S.H, dpr = Math.min(3, window.devicePixelRatio || 1);
    if (S.cv.width !== Math.round(w * dpr) || S.cv.height !== Math.round(H * dpr)) {
      S.cv.width = Math.round(w * dpr); S.cv.height = Math.round(H * dpr);
      S.cv.style.width = w + 'px'; S.cv.style.height = H + 'px';
    }
    const g = S.cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, H);
    const x0 = S.sc.scrollLeft, pps = S.pps;
    const X = t => t * pps - x0;
    const endX = Math.min(w, X(S.dur));
    g.font = '11px system-ui, -apple-system, sans-serif';
    g.textBaseline = 'middle';

    // lanes
    g.fillStyle = '#16171d'; g.fillRect(0, 0, endX, R);
    g.fillStyle = '#1b1d25'; g.fillRect(0, R, endX, SL);
    song.voices.forEach((v, i) => {
      const y = R + SL + G + i * (LH + G);
      g.fillStyle = v.id === S.voiceId ? '#23262f' : '#1b1d25';
      g.fillRect(0, y, endX, LH);
    });

    // selection
    const sx = Math.max(-2, X(S.sel[0])), ex = Math.min(w + 2, X(S.sel[1]));
    if (ex > sx && !(S.sel[0] <= 0 && S.sel[1] >= S.dur)) {
      g.fillStyle = 'rgba(255,255,255,0.07)';
      g.fillRect(sx, R, ex - sx, H - R);
    }
    if (ex > sx) { g.fillStyle = S.recording ? '#ff4b5c' : '#eef0f6'; g.fillRect(sx, R - 3, ex - sx, 3); }

    // ruler
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = steps.find(s => s * pps >= 56) || 300;
    g.fillStyle = '#8c92a3';
    g.strokeStyle = '#3a3e4b';
    g.beginPath();
    for (let t = Math.floor(x0 / pps / step) * step; t <= Math.min(S.dur, (x0 + w) / pps); t += step) {
      const x = Math.round(X(t)) + 0.5;
      g.moveTo(x, R - 9); g.lineTo(x, R - 3);
      g.fillText(fmt(t, step < 1 ? 1 : 0), x + 3, 9);
    }
    g.stroke();

    // song lane + section numbers
    if (S.songPeaks) drawWave(g, S.songPeaks, R, SL, '#5d6375', x0, endX);
    else { g.fillStyle = '#2a2d37'; g.fillRect(0, R + SL / 2 - 1, endX, 2); }
    sections().forEach((sec, i) => {
      const a = X(sec.s), b = X(sec.e);
      if (b < 0 || a > w || b - a < 16) return;
      const lbl = String(i + 1);
      const tw = g.measureText(lbl).width + 8;
      const lx = Math.max(a + 3, Math.min(2, b - tw - 3));
      g.fillStyle = 'rgba(17,18,23,.85)'; g.fillRect(lx, R + 3, tw, 14);
      g.fillStyle = '#eef0f6'; g.fillText(lbl, lx + 4, R + 10);
    });

    // voices
    song.voices.forEach((v, i) => {
      const y = R + SL + G + i * (LH + G);
      const comp = S.comps.get(v.id);
      if (comp) {
        comp.segs.forEach((sg, k) => {
          if (!sg.take) return;
          const a = Math.max(0, X(sg.s)), b = Math.min(endX, X(sg.e));
          if (b <= a) return;
          g.globalAlpha = 0.16; g.fillStyle = v.color; g.fillRect(a, y, b - a, LH);
          g.globalAlpha = 1;
          const prev = comp.segs[k - 1];
          if (prev && prev.take && X(sg.s) >= 0) { g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(Math.round(X(sg.s)), y + 4, 1, LH - 8); }
        });
        drawWave(g, comp.peaks, y, LH, v.color, x0, endX);
      }
      g.font = '600 11px system-ui, -apple-system, sans-serif';
      const tw = g.measureText(v.name).width + 10;
      g.fillStyle = 'rgba(17,18,23,.78)'; g.fillRect(4, y + 4, tw, 15);
      g.fillStyle = v.color; g.fillText(v.name, 9, y + 12);
      g.font = '11px system-ui, -apple-system, sans-serif';
      if (v.id === S.voiceId) { g.fillStyle = v.color; g.fillRect(0, y, 3, LH); }
    });

    // marks
    for (const m of song.marks) {
      const x = Math.round(X(m.t)) + 0.5;
      if (x < -10 || x > w + 10) continue;
      const selm = m.id === S.markSel;
      g.fillStyle = selm ? '#ffd866' : 'rgba(255,255,255,.5)';
      g.fillRect(x - (selm ? 1 : 0.5), R, selm ? 2 : 1, H - R);
      g.beginPath(); g.moveTo(x - 6, 12); g.lineTo(x + 6, 12); g.lineTo(x, 21); g.closePath();
      g.fillStyle = selm ? '#ffd866' : '#c9ccd6'; g.fill();
    }
  }

  function onTap(x, y) {
    const t = clamp((x + S.sc.scrollLeft) / S.pps, 0, S.dur);
    if (y < R) {
      let best = null, bd = 18;
      for (const m of song.marks) { const d = Math.abs(m.t * S.pps - (x + S.sc.scrollLeft)); if (d < bd) { bd = d; best = m; } }
      if (best) { S.markSel = best.id; refreshSel(); return; }
      S.markSel = null;
      seek(t);
      refreshSel();
      return;
    }
    S.markSel = null;
    const lane = Math.floor((y - R - SL - G) / (LH + G));
    if (lane >= 0 && lane < song.voices.length && !S.recording) { S.voiceId = song.voices[lane].id; renderVoices(); }
    tapSection(t);
  }
  function tapSection(t) {
    if (S.recording) return;
    const secs = sections();
    const i = secs.findIndex(x => t >= x.s && t < x.e);
    if (i < 0) return;
    const [a, b] = overlapIdx(S.sel[0], S.sel[1]);
    const single = a === b && a >= 0 && Math.abs(secs[a].s - S.sel[0]) < 1e-3 && Math.abs(secs[a].e - S.sel[1]) < 1e-3;
    if (single && i !== a) S.sel = [secs[Math.min(a, i)].s, secs[Math.max(a, i)].e];
    else S.sel = [secs[i].s, secs[i].e];
    if (!S.tr.playing) S.playhead = S.sel[0];
    refreshSel();
  }
  function seek(t) {
    S.playhead = clamp(t, 0, S.dur);
    if (S.tr.playing && !S.recording) S.tr.play(S.playhead);
    refreshTime();
  }
  function refreshTime() {
    const n = el.querySelector('.now');
    if (n) n.textContent = fmt(S.playhead);
    placePlayhead();
  }
  function refreshSel() {
    const l = el.querySelector('.sel-l');
    if (!l) return;
    const whole = S.sel[0] <= 0.001 && S.sel[1] >= S.dur - 0.001;
    l.innerHTML = `<b>${esc(cap(rangeName(S.sel[0], S.sel[1])))}</b> · ${fmt(S.sel[0])} → ${fmt(S.sel[1])}`;
    el.querySelector('[data-a=whole]').hidden = whole;
    const mb = el.querySelector('.markbar');
    const m = song.marks.find(x => x.id === S.markSel);
    mb.hidden = !m;
    if (m) mb.querySelector('.mk-l').innerHTML = `Mark at <b>${fmt(m.t, 2)}</b>`;
    updateRecUI();
    refreshTime();
    draw();
  }

  // ----- marks -----
  function addMark(t) {
    t = Math.round(t * 100) / 100;
    if (t <= 0.1 || t >= S.dur - 0.1) { toast('Marks have to be inside the song.'); return; }
    if (song.marks.some(m => Math.abs(m.t - t) < 0.25)) { toast('There is already a mark there.'); return; }
    song.marks.push({ id: uid(), t });
    song.marks.sort((a, b) => a.t - b.t);
    save();
    const b = el.querySelector('[data-a=mark]');
    b.classList.add('flash'); setTimeout(() => b.classList.remove('flash'), 250);
    refreshSel();
  }
  function moveMark(m, t) {
    const others = song.marks.filter(x => x !== m).map(x => x.t);
    const lo = Math.max(0.1, ...others.filter(x => x < m.t).map(x => x + 0.2));
    const hi = Math.min(S.dur - 0.1, ...others.filter(x => x > m.t).map(x => x - 0.2));
    const nt = Math.round(clamp(t, lo, hi) * 100) / 100;
    if (Math.abs(S.sel[0] - m.t) < 1e-3) S.sel[0] = nt;
    if (Math.abs(S.sel[1] - m.t) < 1e-3) S.sel[1] = nt;
    m.t = nt;
    save();
    refreshSel();
  }

  // ----- voices & mic & record UI -----
  function renderVoices() {
    const box = el.querySelector('.voices');
    box.innerHTML = song.voices.map(v => {
      const n = song.takes.filter(t => t.voiceId === v.id).length;
      const on = v.id === S.voiceId;
      return `<button role="radio" aria-checked="${on}" class="vchip ${on ? 'on' : ''}" style="--vc:${v.color}" data-v="${esc(v.id)}"><i></i>${esc(v.name)}<small>${n}</small></button>`;
    }).join('');
    box.querySelectorAll('[data-v]').forEach(b => {
      b.onclick = () => { if (S.recording) return; S.voiceId = b.dataset.v; renderVoices(); updateRecUI(); draw(); };
    });
    updateRecUI();
  }
  function updateMicUI() {
    const b = el.querySelector('[data-a=mic]');
    if (!b) return;
    const on = eng.micOn();
    b.classList.toggle('on', on);
    b.querySelector('span').textContent = on ? 'Microphone on' : 'Turn on microphone';
    el.querySelector('.meter').classList.toggle('off', !on);
  }
  async function micToggle(force) {
    const b = el.querySelector('[data-a=mic]');
    if (force !== true && eng.micOn()) { if (!S.recording) { eng.disableMic(); updateMicUI(); } return false; }
    b.disabled = true;
    try { await eng.enableMic(prefs.micId); return true; }
    catch (e) { toast(micErr(e), 7000); return false; }
    finally { b.disabled = false; updateMicUI(); }
  }
  function updateRecUI() {
    const b = el.querySelector('[data-a=rec]');
    if (!b || !song) return;
    const v = voiceOf(S.voiceId);
    b.classList.toggle('recording', S.recording);
    b.innerHTML = S.recording ? `${I.stop}<span>Stop</span>` : `${I.rec}<span>Record ${esc(v.name)} · ${esc(rangeName(S.sel[0], S.sel[1]))}</span>`;
    b.style.setProperty('--vc', v.color);
    const rs = el.querySelector('.rstat');
    if (!S.recording) rs.textContent = eng.micOn() ? `Using ${profile().name} (delay ${profile().ms != null ? profile().ms + ' ms' : 'not measured'}).` : 'Put on your headphones and turn on the microphone.';
    el.querySelectorAll('[data-a=mark],[data-a=home],[data-a=whole],[data-a=mixer],[data-a=takes],[data-a=export],[data-a=menu]').forEach(x => { x.disabled = S.recording; });
    el.querySelector('[data-a=play]').disabled = S.recording;
  }
  function setPlayIcon(p) {
    const b = el.querySelector('[data-a=play]');
    if (b) { b.innerHTML = p ? I.stop : I.play; b.setAttribute('aria-label', p ? 'Stop' : 'Play'); }
  }

  function onTick(t) {
    t = Math.min(t, S.dur);
    S.playhead = t;
    refreshTime();
    const x = t * S.pps, l = S.sc.scrollLeft, w = S.sc.clientWidth;
    if (x < l + 10 || x > l + w * 0.85) S.sc.scrollLeft = x - w * 0.25;
    if (S.recording && S.pending) {
      const rs = el.querySelector('.rstat');
      if (S.tr.syncing) rs.textContent = 'Starting YouTube…';
      else if (t < S.pending.regionStart) rs.textContent = `Get ready… ${(S.pending.regionStart - t).toFixed(1)} s`;
      else rs.innerHTML = `<b class="live">● Recording</b> · until ${fmt(S.pending.regionEnd)}`;
    }
  }

  function startRecording() {
    if (S.tr.playing) { S.tr.stop('user'); return; }
    eng.unlock();
    if (!eng.micOn()) {
      micToggle(true).then(ok => { if (ok) toast('Microphone is on. Check the level meter, then press Record.'); updateRecUI(); });
      return;
    }
    if (S.isYT && !S.yt) { toast('YouTube is still loading…'); return; }
    doRecord({ voiceId: S.voiceId, regionStart: S.sel[0], regionEnd: S.sel[1] });
  }
  function doRecord(r) {
    const from = Math.max(0, r.regionStart - (song.leadIn ?? 3));
    S.pending = { ...r, profileId: prefs.profileId, latency: latencySec() };
    S.recording = true;
    S.markSel = null;
    try {
      S.tr.play(from, { record: true, stopAt: r.regionEnd + 0.6 + S.pending.latency, guideExclude: song.guideSelf ? null : r.voiceId, latency: S.pending.latency, regionStart: r.regionStart });
    } catch (e) {
      S.recording = false; S.pending = null;
      toast(e.message);
    }
    setPlayIcon(S.tr.playing);
    updateRecUI();
    requestWake();
    draw();
  }

  async function onStop(info) {
    if (!S.alive) return;
    const pr = S.pending, wasRec = S.recording;
    S.pending = null; S.recording = false; S.override = null;
    setPlayIcon(false);
    updateRecUI();
    releaseWake();
    if (info.reason === 'yt-blocked') ytNote("YouTube didn't start playing. Tap the video once (iPhones sometimes need this the first time), wait for any ad to finish, then try again.");
    if (!wasRec || !pr) {
      if (info.reason !== 'leave') S.playhead = info.endT >= S.dur - 0.02 ? 0 : clamp(info.endT, 0, S.dur);
      refreshTime(); draw();
      return;
    }
    S.playhead = pr.regionStart;
    refreshTime(); draw();
    if (info.reason === 'leave') return;
    if (!info.rec) { toast('Nothing was recorded. Is the microphone working?'); return; }
    if (info.anchor == null) { toast("Couldn't line up with YouTube, so nothing was kept. Please try again.", 5000); return; }
    const sr = S.sr, data = info.rec.data, anchor = info.anchor, recEnd = anchor + data.length / sr;
    const rs = pr.regionStart;
    const re = Math.min(pr.regionEnd, recEnd, info.reason === 'user' ? info.endT : Infinity);
    if (re - rs < 0.3) { toast('Stopped before the section started, so nothing was kept.'); return; }
    const keepFrom = Math.max(anchor, rs - 1), keepTo = Math.min(recEnd, re + 0.5);
    const i0 = Math.max(0, Math.round((keepFrom - anchor) * sr)), i1 = Math.min(data.length, Math.round((keepTo - anchor) * sr));
    const pk = peakOf(data.subarray(Math.max(0, Math.round((rs - anchor) * sr)), Math.max(0, Math.round((re - anchor) * sr))));
    const pcm = f32toI16(data.subarray(i0, i1));
    const maxRank = song.takes.reduce((m, t) => Math.max(m, t.rank || 0), 0);
    const take = {
      id: uid(), voiceId: pr.voiceId, anchor: anchor + i0 / sr, regionStart: rs, regionEnd: re,
      sampleRate: sr, length: pcm.length, nudgeMs: 0, rank: maxRank + 1, createdAt: Date.now(),
      latencyMs: Math.round(pr.latency * 1000), profileId: pr.profileId, glitch: !!info.glitch
    };
    S.pcm.set(take.id, pcm);
    song.takes.push(take);
    recomp(take.voiceId);
    renderVoices();
    draw();
    const howto = el.querySelector('.howto');
    if (howto) howto.open = false;
    try { await db.blobs.put(db.takeKey(song.id, take.id), pcm.buffer); await save(); persistStorage(); }
    catch (e) { toast('Could not save the take: ' + e.message, 6000); }
    openReview(take, pr, pk, re < pr.regionEnd - 0.05);
  }

  function deleteTake(take) {
    song.takes = song.takes.filter(t => t.id !== take.id);
    S.pcm.delete(take.id);
    recomp(take.voiceId);
    renderVoices();
    draw();
    db.blobs.del(db.takeKey(song.id, take.id)).catch(() => {});
    save();
  }

  function listenTake(take, boost) {
    eng.unlock();
    if (S.isYT && !S.yt) return;
    if (boost) {
      const r = renderComp(take.voiceId, take.id);
      S.override = r ? { vid: take.voiceId, buf: r.buf } : null;
    }
    S.tr.play(Math.max(0, take.regionStart - 2), { stopAt: Math.min(S.dur, take.regionEnd + 1) });
    setPlayIcon(true);
  }

  function openReview(take, pr, pk, early) {
    const v = voiceOf(take.voiceId);
    const warn = [];
    if (pk < 0.01) warn.push('Very quiet. Is the microphone on and close enough?');
    if (pk > 0.98) warn.push('Too loud in places (it may sound distorted). Hold the phone a little further away.');
    if (take.glitch) warn.push('YouTube stuttered during this take, so it may be slightly out of time. Listen, and redo it if it sounds off.');
    if (early) warn.push(`You stopped early, so the take ends at ${fmt(take.regionEnd)}.`);
    sheet({
      title: 'Take saved',
      body: `<p class="rv"><span class="dot" style="background:${v.color}"></span><b>${esc(v.name)}</b> · ${esc(rangeName(take.regionStart, take.regionEnd))} · ${fmt(take.regionStart)} → ${fmt(take.regionEnd)}</p>
        ${warn.map(w => `<p class="warnline">${esc(w)}</p>`).join('')}
        <div class="grid3"><button data-a="listen">${I.play}Listen</button><button data-a="redo">${I.redo}Redo</button><button class="primary" data-a="keep">${I.check}Keep</button></div>
        <button class="ghost danger wide" data-a="del">${I.trash}Delete this take</button>
        <p class="note">Recording the same section again replaces what's there. Earlier takes stay under Takes in case you want one back.</p>`,
      onMount(b, close) {
        b.querySelector('[data-a=listen]').onclick = () => listenTake(take, false);
        b.querySelector('[data-a=redo]').onclick = () => {
          close();
          deleteTake(take);
          eng.unlock();
          doRecord({ voiceId: take.voiceId, regionStart: pr.regionStart, regionEnd: pr.regionEnd });
        };
        b.querySelector('[data-a=keep]').onclick = () => close();
        b.querySelector('[data-a=del]').onclick = () => { close(); deleteTake(take); toast('Take deleted'); };
      },
      onClose() { if (S.tr.playing && !S.recording) S.tr.stop('user'); }
    });
  }

  // ----- sheets -----
  function openMixer() {
    sheet({
      title: 'Mixer',
      body: `<div class="mx"><span class="mx-n">Song${S.isYT ? ' (YouTube)' : ''}</span><input type="range" min="0" max="1" step="0.05" data-song value="${song.songVolume}" aria-label="Song volume"></div>
        ${song.voices.map(v => `<div class="mx"><span class="mx-n"><i class="dot" style="background:${v.color}"></i>${esc(v.name)}</span>
          <input type="range" min="0" max="1" step="0.05" data-vol="${esc(v.id)}" value="${v.volume}" aria-label="${esc(v.name)} volume">
          <button class="sm ${v.muted ? 'on' : ''}" data-mute="${esc(v.id)}" aria-pressed="${v.muted}">${v.muted ? 'Muted' : 'Mute'}</button></div>`).join('')}
        <label class="check"><input type="checkbox" data-self ${song.guideSelf ? 'checked' : ''}><span>While recording a voice, also hear its earlier takes</span></label>
        <label class="field"><span>Lead-in before each section</span><select data-lead>${[1, 2, 3, 4, 5, 6, 8, 10].map(n => `<option value="${n}" ${n === song.leadIn ? 'selected' : ''}>${n} seconds</option>`).join('')}</select></label>
        <p class="note">These levels are for listening and recording here. Export has its own settings.</p>`,
      onMount(b) {
        b.querySelector('[data-song]').oninput = e => { song.songVolume = +e.target.value; S.tr.setSongVolume(song.songVolume); };
        b.querySelectorAll('[data-vol]').forEach(r => { r.oninput = () => { const v = voiceOf(r.dataset.vol); v.volume = +r.value; S.tr.setVoiceGain(v.id, v.muted ? 0 : v.volume); }; });
        b.querySelectorAll('[data-mute]').forEach(x => {
          x.onclick = () => {
            const v = voiceOf(x.dataset.mute);
            v.muted = !v.muted;
            x.classList.toggle('on', v.muted); x.textContent = v.muted ? 'Muted' : 'Mute'; x.setAttribute('aria-pressed', v.muted);
            S.tr.setVoiceGain(v.id, v.muted ? 0 : v.volume);
          };
        });
        b.querySelector('[data-self]').onchange = e => { song.guideSelf = e.target.checked; };
        b.querySelector('[data-lead]').onchange = e => { song.leadIn = +e.target.value; prefs.leadIn = song.leadIn; savePrefs(); };
      },
      onClose() { save(); }
    });
  }

  function openTakes() {
    const vid = S.voiceId, v = voiceOf(vid);
    sheet({
      title: 'Takes: ' + v.name,
      body: `<div class="takes"></div><div class="row end"><button class="sm" data-a="clean">Remove unused takes</button></div>`,
      onMount(b) {
        const render = () => {
          const takes = song.takes.filter(t => t.voiceId === vid).sort((x, y) => y.rank - x.rank);
          const used = new Set((S.comps.get(vid)?.segs || []).filter(s => s.take).map(s => s.take.id));
          b.querySelector('[data-a=clean]').hidden = takes.every(t => used.has(t.id));
          b.querySelector('.takes').innerHTML = takes.length ? takes.map(t => {
            const n = t.nudgeMs || 0;
            return `<div class="take ${used.has(t.id) ? '' : 'unused'}">
              <div class="tk-h"><b>${fmt(t.regionStart)} → ${fmt(t.regionEnd)}</b><span>${esc(rangeName(t.regionStart, t.regionEnd))}</span>${used.has(t.id) ? '' : '<em>not used</em>'}${t.glitch ? '<em class="w">check timing</em>' : ''}</div>
              <div class="tk-m">Recorded ${new Date(t.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} · timing ${n === 0 ? 'as recorded' : Math.abs(n) + ' ms ' + (n > 0 ? 'later' : 'earlier')}</div>
              <div class="row wrap"><button class="sm" data-l="${t.id}">${I.play}Listen</button>${used.has(t.id) ? '' : `<button class="sm" data-u="${t.id}">Use this take</button>`}
                <button class="sm" data-n="-10" data-t="${t.id}">Earlier</button><button class="sm" data-n="10" data-t="${t.id}">Later</button>
                <button class="icon ghost danger" data-d="${t.id}" aria-label="Delete take">${I.trash}</button></div></div>`;
          }).join('') : `<p class="note">No takes for ${esc(v.name)} yet.</p>`;
          const T = id => song.takes.find(t => t.id === id);
          b.querySelectorAll('[data-l]').forEach(x => { x.onclick = () => listenTake(T(x.dataset.l), true); });
          b.querySelectorAll('[data-u]').forEach(x => {
            x.onclick = () => { T(x.dataset.u).rank = song.takes.reduce((m, t) => Math.max(m, t.rank || 0), 0) + 1; recomp(vid); save(); draw(); render(); };
          });
          b.querySelectorAll('[data-n]').forEach(x => {
            x.onclick = () => { const t = T(x.dataset.t); t.nudgeMs = (t.nudgeMs || 0) + +x.dataset.n; recomp(vid); save(); draw(); render(); };
          });
          b.querySelectorAll('[data-d]').forEach(x => {
            x.onclick = async () => { if (await ask({ title: 'Delete take?', text: 'This take will be removed for good.', ok: 'Delete', danger: true })) { deleteTake(T(x.dataset.d)); render(); } };
          });
        };
        b.querySelector('[data-a=clean]').onclick = async () => {
          const used = new Set((S.comps.get(vid)?.segs || []).filter(s => s.take).map(s => s.take.id));
          const unused = song.takes.filter(t => t.voiceId === vid && !used.has(t.id));
          if (!unused.length) return;
          if (!(await ask({ title: 'Remove unused takes?', text: `${unused.length} take${unused.length === 1 ? ' is' : 's are'} completely covered by newer takes and will be deleted.`, ok: 'Remove', danger: true }))) return;
          unused.forEach(deleteTake);
          render();
        };
        render();
      },
      onClose() { S.override = null; if (S.tr.playing && !S.recording) S.tr.stop('user'); }
    });
  }

  function openExport() {
    const o = Object.assign({ solo: true, practice: true, full: true, others: 0.3, withSong: true, songLevel: 0.5, format: 'mp3', norm: true }, song.exportOpts || {});
    const ready = song.voices.filter(v => S.comps.has(v.id));
    let revoke = null;
    sheet({
      title: 'Files for the choir',
      body: ready.length ? `<div class="stack">
        <label class="check"><input type="checkbox" name="solo" ${o.solo ? 'checked' : ''}><span><b>Each voice on its own</b><small>${ready.map(v => esc(v.name)).join(', ')}</small></span></label>
        <label class="check"><input type="checkbox" name="practice" ${o.practice ? 'checked' : ''}><span><b>Practice track per voice</b><small>That voice loud, the others softer${S.songBuf ? ', plus the song' : ''}</small></span></label>
        <label class="check"><input type="checkbox" name="full" ${o.full ? 'checked' : ''}><span><b>Full choir</b><small>All voices together${S.songBuf ? ', plus the song' : ''}</small></span></label>
        <label class="field"><span>Other voices in practice tracks: <b class="ov-v">${Math.round(o.others * 100)}%</b></span><input type="range" name="others" min="0" max="1" step="0.05" value="${o.others}"></label>
        ${S.songBuf ? `<label class="check"><input type="checkbox" name="withSong" ${o.withSong ? 'checked' : ''}><span><b>Include the original song</b><small>In practice tracks and the full choir</small></span></label>
          <label class="field"><span>Song level: <b class="sl-v">${Math.round(o.songLevel * 100)}%</b></span><input type="range" name="songLevel" min="0.05" max="1" step="0.05" value="${o.songLevel}"></label>`
          : `<p class="note">The YouTube audio can't be put into files, so these contain your voices only.</p>`}
        <div class="seg"><button data-f="mp3">MP3 · small</button><button data-f="wav">WAV · full quality</button></div>
        <label class="check"><input type="checkbox" name="norm" ${o.norm ? 'checked' : ''}><span><b>Even out loudness</b><small>Brings every voice to the same level</small></span></label>
        ${ready.length < song.voices.length ? `<p class="note">Not recorded yet, so left out: ${song.voices.filter(v => !S.comps.has(v.id)).map(v => esc(v.name)).join(', ')}.</p>` : ''}
        <button class="primary big" data-a="make">Make files</button>
        <div class="prog" hidden><div class="bar2"><i></i></div><p class="note pst"></p></div>
        <div class="files"></div></div>` : `<p class="note">Record at least one voice first.</p>`,
      onMount(b) {
        if (!ready.length) return;
        const fmtBtns = b.querySelectorAll('[data-f]');
        const setF = f => { o.format = f; fmtBtns.forEach(x => x.classList.toggle('on', x.dataset.f === f)); };
        setF(o.format);
        fmtBtns.forEach(x => { x.onclick = () => setF(x.dataset.f); });
        b.querySelector('[name=others]').oninput = e => { b.querySelector('.ov-v').textContent = Math.round(e.target.value * 100) + '%'; };
        const sl = b.querySelector('[name=songLevel]');
        if (sl) sl.oninput = e => { b.querySelector('.sl-v').textContent = Math.round(e.target.value * 100) + '%'; };
        b.querySelector('[data-a=make]').onclick = async () => {
          for (const k of ['solo', 'practice', 'full', 'norm', 'withSong']) { const i = b.querySelector(`[name=${k}]`); if (i) o[k] = i.checked; }
          o.others = +b.querySelector('[name=others]').value;
          if (sl) o.songLevel = +sl.value;
          if (!o.solo && !o.practice && !o.full) { toast('Pick at least one kind of file.'); return; }
          song.exportOpts = { ...o };
          save();
          const btn = b.querySelector('[data-a=make]'), prog = b.querySelector('.prog'), files = b.querySelector('.files');
          btn.disabled = true; prog.hidden = false; files.innerHTML = '';
          if (revoke) revoke();
          try {
            const out = await buildExports({
              songName: song.name, sr: S.sr, songBuf: S.songBuf || null, opts: o,
              voices: ready.map(v => ({ name: v.name, data: S.comps.get(v.id).buf.getChannelData(0) })),
              onStatus: (t, p) => { b.querySelector('.pst').textContent = t; b.querySelector('.bar2 i').style.transform = `scaleX(${p})`; }
            });
            if (!out.length) { files.innerHTML = '<p class="note">Nothing to make with these choices (practice tracks and full choir need at least two voices, or the song).</p>'; }
            else {
              files.innerHTML = `<button class="primary wide" data-shareall hidden>${I.share}Share all ${out.length} files</button>` + fileRows(out);
              revoke = bindFiles(files, out);
            }
          } catch (e) { toast('Export failed: ' + e.message, 6000); }
          btn.disabled = false; prog.hidden = true;
        };
      },
      onClose() { if (revoke) setTimeout(revoke, 60000); }
    });
  }

  function openMenu() {
    sheet({
      title: song.name,
      body: `<div class="menu">
        <button data-m="edit">Edit name, voices${S.isYT ? ', start & end' : ''}</button>
        ${S.isYT ? '<button data-m="next">Next song in this video</button>' : ''}
        <button data-m="backup">Save a backup file</button>
        <button data-m="del" class="danger">Delete song</button></div>
        <p class="note">A backup file holds this song with all its takes. Keep it somewhere safe; you can restore it on any phone from the home screen.</p>`,
      onMount(b, close) {
        b.querySelector('[data-m=edit]').onclick = () => { close(); go(viewSetup, song); };
        const nx = b.querySelector('[data-m=next]');
        if (nx) nx.onclick = () => { close(); go(viewSetup, null, { type: 'youtube', url: song.source.url, start: song.end, end: null }); };
        b.querySelector('[data-m=backup]').onclick = async () => {
          const blob = await makeBackup(song);
          close();
          const files = [{ name: `${song.name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim() || 'Song'} backup.choir`, blob }];
          let rv = null;
          sheet({ title: 'Backup ready', body: `<div class="files">${fileRows(files)}</div>`, onMount(bb) { rv = bindFiles(bb, files); }, onClose() { setTimeout(() => rv && rv(), 60000); } });
        };
        b.querySelector('[data-m=del]').onclick = async () => {
          close();
          if (await ask({ title: 'Delete song?', text: `“${song.name}” and all ${song.takes.length} takes will be deleted from this phone.`, ok: 'Delete', danger: true })) {
            await db.deleteSong(song.id);
            go(viewHome);
          }
        };
      }
    });
  }

  function requestWake() {
    try { if (navigator.wakeLock && !wake) navigator.wakeLock.request('screen').then(w => { wake = w; }).catch(() => {}); } catch (e) { /* */ }
  }
  function releaseWake() {
    try { if (wake) wake.release(); } catch (e) { /* */ }
    wake = null;
  }
}

// ======================================================================
// BOOT
// ======================================================================
document.addEventListener('pointerdown', () => { if (eng.getCtx().state !== 'running') eng.unlock(); }, { capture: true });

(async () => {
  try {
    const p = await db.settings.get('prefs', null);
    if (p && p.profiles && p.profiles.length) prefs = Object.assign(prefs, p);
  } catch (e) {
    app.innerHTML = '<p class="pad note">This browser is blocking storage (private mode?). Recordings cannot be saved here.</p>';
    return;
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  go(viewHome);
})();

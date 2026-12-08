// YouTube: link parsing and a thin wrapper around the official IFrame player.
let apiPromise = null;

export function loadYTApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!apiPromise) apiPromise = new Promise((res, rej) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); res(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; rej(new Error('Could not reach YouTube. Check your internet connection.')); };
    document.head.append(s);
  });
  return apiPromise;
}

function parseT(v) {
  if (!v) return 0;
  if (/^\d+(\.\d+)?$/.test(v)) return +v;
  const m = String(v).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

export function parseYouTube(s) {
  s = String(s || '').trim();
  let id = null, t = 0;
  try {
    const u = new URL(s.includes('://') ? s : 'https://' + s);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      id = u.searchParams.get('v');
      if (!id) {
        const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/);
        if (m) id = m[2];
      }
    }
    t = parseT(u.searchParams.get('t') || u.searchParams.get('start'));
  } catch (e) { /* not a URL */ }
  if (!id && /^[\w-]{11}$/.test(s)) id = s;
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  return { id, t };
}

export function ytErrorText(code) {
  if (code === 101 || code === 150 || code === 152) return "The owner of this video doesn't allow it to be played inside other apps. Try another upload of the same piece.";
  if (code === 100) return 'This video was not found (it may be private or removed).';
  if (code === 2) return "That YouTube link isn't valid.";
  return 'YouTube could not play this video (error ' + code + ').';
}

export class YTP {
  static async create(el, videoId, { controls = 1, start = 0, onState, onError } = {}) {
    const YT = await loadYTApi();
    return new Promise((res, rej) => {
      let ready = false;
      const timer = setTimeout(() => { if (!ready) rej(new Error('The YouTube player did not load.')); }, 20000);
      const p = new YT.Player(el, {
        videoId, width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, controls, start: Math.floor(start), iv_load_policy: 3, fs: 0, disablekb: 1, modestbranding: 1 },
        events: {
          onReady: () => { ready = true; clearTimeout(timer); res(new YTP(p)); },
          onStateChange: e => onState && onState(e.data),
          onError: e => { onError && onError(e.data); if (!ready) { clearTimeout(timer); rej(new Error(ytErrorText(e.data))); } }
        }
      });
    });
  }
  constructor(p) { this.p = p; }
  play() { this.p.playVideo(); }
  pause() { this.p.pauseVideo(); }
  seek(t) { this.p.seekTo(Math.max(0, t), true); }
  time() { return this.p.getCurrentTime ? (this.p.getCurrentTime() || 0) : 0; }
  state() { return this.p.getPlayerState ? this.p.getPlayerState() : -1; }
  duration() { return this.p.getDuration ? (this.p.getDuration() || 0) : 0; }
  setVolume(v) { try { this.p.setVolume(Math.round(v)); if (v > 0) this.p.unMute(); } catch (e) { /* ignore */ } }
  destroy() { try { this.p.destroy(); } catch (e) { /* ignore */ } }
}

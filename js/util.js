// Small DOM + formatting helpers shared by the app.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// 83.4 -> "1:23.4"  (dec = digits after the point)
export function fmt(t, dec = 1) {
  if (!isFinite(t)) t = 0;
  const neg = t < 0; t = Math.abs(t);
  const k = 10 ** dec;
  const total = Math.round(t * k);
  const m = Math.floor(total / (60 * k));
  const rest = (total - m * 60 * k) / k;
  const s = rest.toFixed(dec);
  return (neg ? '-' : '') + m + ':' + (rest < 10 ? '0' : '') + s;
}

// "1:23.4", "83.4", "1:02:03" -> seconds
export function parseTime(str) {
  str = String(str ?? '').trim().replace(',', '.');
  if (!str) return NaN;
  let s = 0;
  for (const p of str.split(':')) {
    if (p === '' || isNaN(+p)) return NaN;
    s = s * 60 + +p;
  }
  return s;
}

// File names: letters, digits, spaces and . _ - only.
export function safeName(s) {
  return String(s ?? '').normalize('NFC').replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim() || 'Song';
}

export function fmtBytes(n) {
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export function toast(msg, ms = 3200) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = h(`<div class="toast" role="status">${esc(msg)}</div>`);
  box.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, ms);
}

const X = '<svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

// Bottom sheet dialog. onMount(bodyEl, close)
export function sheet({ title, body, onMount, onClose, cls = '' }) {
  const ov = h(`<div class="ov"><div class="sheet ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sh-h"><h2>${esc(title)}</h2><button class="icon ghost" data-close aria-label="Close">${X}</button></div>
    <div class="sh-b">${body}</div></div></div>`);
  document.body.append(ov);
  requestAnimationFrame(() => ov.classList.add('in'));
  let closed = false;
  const key = e => { if (e.key === 'Escape') close(); };
  function close() {
    if (closed) return;
    closed = true;
    ov.classList.remove('in');
    setTimeout(() => ov.remove(), 220);
    document.removeEventListener('keydown', key);
    onClose && onClose();
  }
  document.addEventListener('keydown', key);
  ov.addEventListener('click', e => {
    if (e.target === ov || e.target.closest('[data-close]')) close();
  });
  const b = ov.querySelector('.sh-b');
  onMount && onMount(b, close);
  return { el: b, close };
}

export function ask({ title, text, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise(res => {
    let answered = false;
    sheet({
      title,
      body: `<p class="note">${esc(text)}</p><div class="row end"><button data-c>${esc(cancel)}</button><button class="${danger ? 'dangerfill' : 'primary'}" data-ok>${esc(ok)}</button></div>`,
      onMount(b, close) {
        b.querySelector('[data-c]').onclick = () => { answered = true; res(false); close(); };
        b.querySelector('[data-ok]').onclick = () => { answered = true; res(true); close(); };
      },
      onClose() { if (!answered) res(false); }
    });
  });
}

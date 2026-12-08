// IndexedDB storage: song descriptions, raw audio (as ArrayBuffers) and settings.
const NAME = 'choir-recorder', VERSION = 1;
let dbp = null;

function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('songs')) d.createObjectStore('songs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function run(store, mode, fn) {
  return open().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    let out;
    const r = fn(t.objectStore(store));
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage write was cancelled (is the phone full?)'));
  }));
}

export const songs = {
  all: () => run('songs', 'readonly', s => s.getAll()),
  get: id => run('songs', 'readonly', s => s.get(id)),
  put: song => run('songs', 'readwrite', s => s.put(JSON.parse(JSON.stringify(song)))),
  del: id => run('songs', 'readwrite', s => s.delete(id)),
};

export const blobs = {
  get: k => run('blobs', 'readonly', s => s.get(k)),
  put: (k, v) => run('blobs', 'readwrite', s => s.put(v, k)),
  del: k => run('blobs', 'readwrite', s => s.delete(k)),
  delPrefix: p => run('blobs', 'readwrite', s => s.delete(IDBKeyRange.bound(p, p + '￿'))),
};

export const settings = {
  get: (k, def) => run('settings', 'readonly', s => s.get(k)).then(v => v === undefined ? def : v),
  set: (k, v) => run('settings', 'readwrite', s => s.put(v, k)),
};

export const songKey = id => id + ':song';
export const takeKey = (id, tid) => id + ':take:' + tid;

export async function deleteSong(id) {
  await blobs.delPrefix(id + ':');
  await songs.del(id);
}

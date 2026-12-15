// Tiny IndexedDB wrapper. Everything lives on the phone.
const DB_NAME = 'dumpling', VER = 1;
const STORES = ['items', 'pages', 'spaces', 'chat', 'blobs', 'kv'];
let _db;

function open() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: s === 'kv' ? 'k' : 'id' });
    };
    r.onsuccess = () => { _db = r.result; res(_db); };
    r.onerror = () => rej(r.error);
  });
}
const tx = async (store, mode, fn) => {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  });
};
export const db = {
  get: (s, id) => tx(s, 'readonly', st => st.get(id)),
  all: (s) => tx(s, 'readonly', st => st.getAll()),
  put: (s, v) => tx(s, 'readwrite', st => st.put(v)),
  putMany: (s, vs) => tx(s, 'readwrite', st => { vs.forEach(v => st.put(v)); }),
  del: (s, id) => tx(s, 'readwrite', st => st.delete(id)),
  clear: (s) => tx(s, 'readwrite', st => st.clear()),
  async kv(k, v) {
    if (v === undefined) { const r = await this.get('kv', k); return r ? r.v : undefined; }
    return this.put('kv', { k, v });
  },
  async wipe() { for (const s of STORES) await this.clear(s); },
};
export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

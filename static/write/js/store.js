// Local storage on the device: IndexedDB in the browser, an in-memory map for tests.

export class MemoryStore {
  constructor() { this.items = new Map(); this.settings = new Map(); }
  async all() { return [...this.items.values()].map((x) => structuredClone(x)); }
  async get(id) { const v = this.items.get(id); return v ? structuredClone(v) : null; }
  async put(item) { this.items.set(item.id, structuredClone(item)); return item; }
  async delete(id) { this.items.delete(id); }
  async getSetting(k, dflt = null) { return this.settings.has(k) ? this.settings.get(k) : dflt; }
  async setSetting(k, v) { this.settings.set(k, v); }
}

export class IdbStore {
  constructor(name = 'ywgi-writer') { this.name = name; this.dbp = null; }

  db() {
    if (!this.dbp) {
      this.dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(this.name, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbp;
  }

  async tx(storeName, mode, fn) {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const s = t.objectStore(storeName);
      let result;
      const req = fn(s);
      if (req) req.onsuccess = () => { result = req.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  all() { return this.tx('items', 'readonly', (s) => s.getAll()); }
  async get(id) { return (await this.tx('items', 'readonly', (s) => s.get(id))) || null; }
  async put(item) { await this.tx('items', 'readwrite', (s) => s.put(item)); return item; }
  delete(id) { return this.tx('items', 'readwrite', (s) => s.delete(id)); }
  async getSetting(k, dflt = null) {
    const v = await this.tx('settings', 'readonly', (s) => s.get(k));
    return v === undefined ? dflt : v;
  }
  setSetting(k, v) { return this.tx('settings', 'readwrite', (s) => s.put(v, k)); }
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* not supported */ }
  return false;
}

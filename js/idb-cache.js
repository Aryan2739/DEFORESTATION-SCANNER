(function (root) {
  "use strict";

  const DB_NAME = "deforestation-scanner-cache";
  const STORE_NAME = "composites";
  const DB_VERSION = 1;
  const CACHE_SCHEMA_VERSION = 1;
  const MAX_ENTRIES = 6;
  const OPEN_TIMEOUT_MS = 2000;

  function createCompositeIdbCache(options = {}) {
    const schemaVersion = options.schemaVersion ?? CACHE_SCHEMA_VERSION;
    const maxEntries = Math.max(1, options.maxEntries ?? MAX_ENTRIES);
    const dbName = options.dbName ?? DB_NAME;
    const storeName = options.storeName ?? STORE_NAME;
    const idbProvider = () =>
      Object.prototype.hasOwnProperty.call(options, "indexedDB")
        ? options.indexedDB
        : (typeof root !== "undefined" ? root.indexedDB : undefined);

    let dbPromise = null;
    let disabled = false;

    function openDb() {
      if (disabled) return Promise.resolve(null);
      let idb;
      try {
        idb = idbProvider();
      } catch {
        disabled = true;
        return Promise.resolve(null);
      }
      if (!idb || typeof idb.open !== "function") {
        disabled = true;
        return Promise.resolve(null);
      }
      if (dbPromise) return dbPromise;

      dbPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (db) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!db) dbPromise = null;
          resolve(db);
        };
        const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS);

        let req;
        try {
          req = idb.open(dbName, DB_VERSION);
        } catch {
          disabled = true;
          finish(null);
          return;
        }

        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName, { keyPath: "key" });
            }
          } catch {
            // Handled by onerror/finish(null)
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          try {
            db.onversionchange = () => {
              try { db.close(); } catch { /* ignore */ }
              dbPromise = null;
            };
          } catch { /* ignore */ }
          finish(db);
        };
        req.onerror = () => {
          finish(null);
        };
        req.onblocked = () => {
          finish(null);
        };
      });

      return dbPromise;
    }

    function runRequest(db, mode, fn) {
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          const req = fn(store);
          if (!req) {
            tx.oncomplete = () => resolve({ ok: true, value: undefined });
            tx.onerror = () => resolve({ ok: false, value: undefined });
            tx.onabort = () => resolve({ ok: false, value: undefined });
            return;
          }
          req.onsuccess = () => resolve({ ok: true, value: req.result });
          req.onerror = () => resolve({ ok: false, value: undefined });
        } catch {
          resolve({ ok: false, value: undefined });
        }
      });
    }

    async function get(key) {
      try {
        const db = await openDb();
        if (!db) return null;
        const res = await runRequest(db, "readonly", (store) => store.get(key));
        if (!res.ok || !res.value) return null;
        const record = res.value;
        if (record.schemaVersion !== schemaVersion || !record.value) {
          await remove(key);
          return null;
        }
        // Touch LRU timestamp (best effort; failure must never block returning cached data)
        runRequest(db, "readwrite", (store) =>
          store.put({ ...record, lastAccessed: Date.now() })
        ).catch(() => {});
        return record.value;
      } catch {
        return null;
      }
    }

    async function remove(key) {
      try {
        const db = await openDb();
        if (!db) return false;
        const res = await runRequest(db, "readwrite", (store) => store.delete(key));
        return res.ok;
      } catch {
        return false;
      }
    }

    async function enforceLru(db) {
      const allRes = await runRequest(db, "readonly", (store) => store.getAll());
      if (!allRes.ok || !Array.isArray(allRes.value)) return;
      const entries = allRes.value;
      const stale = entries.filter((e) => e.schemaVersion !== schemaVersion);
      const valid = entries
        .filter((e) => e.schemaVersion === schemaVersion)
        .sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));

      const toDelete = stale.map((e) => e.key);
      if (valid.length > maxEntries) {
        const overflow = valid.length - maxEntries;
        for (let i = 0; i < overflow; i++) {
          toDelete.push(valid[i].key);
        }
      }
      if (toDelete.length === 0) return;
      await runRequest(db, "readwrite", (store) => {
        for (const k of toDelete) {
          store.delete(k);
        }
        return null;
      });
    }

    async function set(key, value) {
      try {
        const db = await openDb();
        if (!db) return false;
        const record = {
          key,
          schemaVersion,
          lastAccessed: Date.now(),
          value,
        };
        const res = await runRequest(db, "readwrite", (store) => store.put(record));
        if (!res.ok) return false;
        await enforceLru(db);
        return true;
      } catch {
        return false;
      }
    }

    async function count() {
      try {
        const db = await openDb();
        if (!db) return 0;
        const res = await runRequest(db, "readonly", (store) => store.count());
        return res.ok && typeof res.value === "number" ? res.value : 0;
      } catch {
        return 0;
      }
    }

    return {
      schemaVersion,
      maxEntries,
      get,
      set,
      remove,
      count,
    };
  }

  const IdbCacheUtils = {
    DB_NAME,
    STORE_NAME,
    DB_VERSION,
    CACHE_SCHEMA_VERSION,
    MAX_ENTRIES,
    createCompositeIdbCache,
  };

  root.IdbCacheUtils = IdbCacheUtils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = IdbCacheUtils;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);

function database() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("lucid", 2);
    r.onupgradeneeded = (e) => {
      const db = r.result;
      if (!db.objectStoreNames.contains("pending")) {
        db.createObjectStore("pending", { keyPath: "tag" });
      }
      if (!db.objectStoreNames.contains("drafts")) {
        db.createObjectStore("drafts", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("snapshots")) {
        db.createObjectStore("snapshots", { keyPath: "id" });
      }
      void e;
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function transact(storeName, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const req = fn(tx.objectStore(storeName));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// Annotation OR-Set offline queue
export const enqueue = (row) => transact("pending", (s) => s.put(row));
export const remove = (tag) => transact("pending", (s) => s.delete(tag));
export const pending = () => transact("pending", (s) => s.getAll());

// Guide choice offline drafts: status in drafted | sealed | superseded | rejected | resolved
export const saveDraft = (draft) => transact("drafts", (s) => s.put(draft));
export const deleteDraft = (key) => transact("drafts", (s) => s.delete(key));
export const listDrafts = () => transact("drafts", (s) => s.getAll());

// Authorized snapshot cache for offline viewing
export const saveSnapshot = (snap) => transact("snapshots", (s) => s.put(snap));
export const getSnapshot = (id) => transact("snapshots", (s) => s.get(id));

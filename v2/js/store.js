const DB_NAME = "qa-audit-desk-v2";
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("This browser does not support offline storage."));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("audits")) db.createObjectStore("audits", { keyPath: "uid" });
        if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "key" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open offline storage."));
      request.onblocked = () => reject(new Error("Offline storage is blocked by another app tab."));
    });
  }
  return dbPromise;
}

function transact(storeName, mode, action) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = action(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result && "result" in result ? result.result : result);
    tx.onerror = () => reject(tx.error || new Error(`Could not update ${storeName}.`));
    tx.onabort = () => reject(tx.error || new Error(`Could not save ${storeName}.`));
  }));
}

export function getAll(storeName) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error(`Could not read ${storeName}.`));
  }));
}

export function put(storeName, value) {
  return transact(storeName, "readwrite", store => store.put(value));
}

export function remove(storeName, key) {
  return transact(storeName, "readwrite", store => store.delete(key));
}

export async function getMeta(key) {
  const rows = await openDb().then(db => new Promise((resolve, reject) => {
    const request = db.transaction("meta", "readonly").objectStore("meta").get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Could not read app settings."));
  }));
  return rows ? rows.value : null;
}

export function setMeta(key, value) {
  return put("meta", { key, value });
}

export async function saveAudit(audit) {
  await put("audits", audit);
}

export async function queueAudit(audit) {
  const queuedAt = `${new Date().toISOString()}-${crypto.randomUUID ? crypto.randomUUID() : Math.random()}`;
  const queuedBy = audit.lastEditedBy || audit.owner;
  await put("queue", { key: `${queuedBy}:${audit.uid}`, uid: audit.uid, audit, queuedBy, queuedAt });
}

export async function clearQueuedAudit(key, expectedQueuedAt) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    const store = tx.objectStore("queue");
    const request = store.get(key);
    let removed = false;
    request.onsuccess = () => {
      if (request.result && request.result.queuedAt === expectedQueuedAt) {
        store.delete(key);
        removed = true;
      }
    };
    tx.oncomplete = () => resolve(removed);
    tx.onerror = () => reject(tx.error || new Error("Could not clear the sync queue."));
  });
}

export async function getQueuedAudits() {
  return (await getAll("queue")).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

export async function replaceAudits(audits) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("audits", "readwrite");
    const store = tx.objectStore("audits");
    store.clear();
    audits.forEach(audit => store.put(audit));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Could not update offline audits."));
  });
}

export async function replaceQueuedAudits(audits) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    const store = tx.objectStore("queue");
    store.clear();
    audits.forEach(item => store.put(item));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Could not update offline sync queue."));
  });
}

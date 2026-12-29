import type { HistoryEntry } from "./types";

const DB_NAME = "beamdrop_local_db";
const DB_VERSION = 1;
const CHUNKS_STORE = "transfer_chunks";
const HISTORY_STORE = "transfer_history";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        const store = db.createObjectStore(CHUNKS_STORE, { keyPath: "key" });
        store.createIndex("by_transfer_file", ["transferId", "fileId"], { unique: false });
        store.createIndex("by_transfer", "transferId", { unique: false });
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        const h = db.createObjectStore(HISTORY_STORE, { keyPath: "id" });
        h.createIndex("by_timestamp", "timestamp", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function saveReceivedChunk(
  transferId: string,
  fileId: string,
  chunkIndex: number,
  data: ArrayBuffer
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, "readwrite");
    tx.objectStore(CHUNKS_STORE).put({
      key: `${transferId}:${fileId}:${chunkIndex}`,
      transferId,
      fileId,
      chunkIndex,
      data,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getReceivedChunkCount(transferId: string, fileId: string): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, "readonly");
    const idx = tx.objectStore(CHUNKS_STORE).index("by_transfer_file");
    const req = idx.getAllKeys([transferId, fileId]);
    req.onsuccess = () => resolve(req.result.length);
    req.onerror = () => reject(req.error);
  });
}

export async function getReceivedChunkIndices(transferId: string, fileId: string): Promise<number[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, "readonly");
    const idx = tx.objectStore(CHUNKS_STORE).index("by_transfer_file");
    const req = idx.getAll([transferId, fileId]);
    req.onsuccess = () => {
      const indices = (req.result as Array<{ chunkIndex: number }>).map((r) => r.chunkIndex).sort((a, b) => a - b);
      resolve(indices);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function assembleReceivedFile(
  transferId: string,
  fileId: string,
  mimeType: string
): Promise<Blob> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, "readonly");
    const idx = tx.objectStore(CHUNKS_STORE).index("by_transfer_file");
    const req = idx.getAll([transferId, fileId]);
    req.onsuccess = () => {
      const rows = (req.result as Array<{ chunkIndex: number; data: ArrayBuffer }>).sort(
        (a, b) => a.chunkIndex - b.chunkIndex
      );
      resolve(new Blob(rows.map((r) => r.data), { type: mimeType || "application/octet-stream" }));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearTransferChunks(transferId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CHUNKS_STORE, "readwrite");
      const store = tx.objectStore(CHUNKS_STORE);
      const idx = store.index("by_transfer");
      const req = idx.getAllKeys(transferId);
      req.onsuccess = () => {
        for (const k of req.result) {
          store.delete(k);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup failures
  }
}

export async function addHistoryEntry(entry: HistoryEntry): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, "readwrite");
      tx.objectStore(HISTORY_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore when IndexedDB unavailable
  }
}

export async function getHistoryEntries(): Promise<HistoryEntry[]> {
  try {
    const db = await openDb();
    return await new Promise<HistoryEntry[]>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, "readonly");
      const req = tx.objectStore(HISTORY_STORE).getAll();
      req.onsuccess = () => {
        const list = (req.result as HistoryEntry[]).sort((a, b) => b.timestamp - a.timestamp);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function clearHistoryEntries(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, "readwrite");
      tx.objectStore(HISTORY_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

// Local persistence in IndexedDB. Nothing ever leaves the device.
//
// Object stores:
//   summaries: PuzzleSummary         (small; loaded for the library)
//   saves:     { id, save: SavedGame } (game state; written after every meaningful change)
//   images:    { id, image: Blob, thumbnail: Blob }  (normalised source image + thumbnail)
// A summary and its save are written in one transaction, so they can never disagree and a
// crash mid-write leaves the previous version intact (IndexedDB transactions are atomic).

import { SavedGame, PuzzleSummary } from '../engine/savedGame';

const DB_NAME = 'jigsaw';
const DB_VERSION = 1;

export interface StoredImage {
  id: string;
  image: Blob;
  thumbnail: Blob;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('summaries')) db.createObjectStore('summaries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('saves')) db.createObjectStore('saves', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => { dbPromise = null; reject(request.error); };
  });
  return dbPromise;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export const PuzzleStore = {
  /** Asks the browser to keep our data even under storage pressure (granted for Home Screen apps). */
  async requestPersistence(): Promise<boolean> {
    try { return (await navigator.storage?.persist?.()) ?? false; } catch { return false; }
  },

  async listSummaries(): Promise<PuzzleSummary[]> {
    const db = await openDB();
    const all = await promisify(db.transaction('summaries').objectStore('summaries').getAll() as IDBRequest<PuzzleSummary[]>);
    return all.sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
  },

  async getSummary(id: string): Promise<PuzzleSummary | undefined> {
    const db = await openDB();
    return promisify(db.transaction('summaries').objectStore('summaries').get(id) as IDBRequest<PuzzleSummary | undefined>);
  },

  async loadSave(id: string): Promise<SavedGame | undefined> {
    const db = await openDB();
    const row = await promisify(db.transaction('saves').objectStore('saves').get(id) as IDBRequest<{ id: string; save: SavedGame } | undefined>);
    return row?.save;
  },

  async getImage(id: string): Promise<StoredImage | undefined> {
    const db = await openDB();
    return promisify(db.transaction('images').objectStore('images').get(id) as IDBRequest<StoredImage | undefined>);
  },

  /** Creates a new puzzle: image, summary and initial save in a single transaction. */
  async createPuzzle(image: StoredImage, summary: PuzzleSummary, save: SavedGame): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(['images', 'summaries', 'saves'], 'readwrite');
    tx.objectStore('images').put(image);
    tx.objectStore('summaries').put(summary);
    tx.objectStore('saves').put({ id: summary.id, save });
    await done(tx);
  },

  /** Atomically writes a puzzle's summary and save. */
  async writeProgress(summary: PuzzleSummary, save: SavedGame): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(['summaries', 'saves'], 'readwrite');
    tx.objectStore('summaries').put(summary);
    tx.objectStore('saves').put({ id: summary.id, save });
    await done(tx);
  },

  async deletePuzzle(id: string): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(['images', 'summaries', 'saves'], 'readwrite');
    tx.objectStore('images').delete(id);
    tx.objectStore('summaries').delete(id);
    tx.objectStore('saves').delete(id);
    await done(tx);
  },
};

export function newPuzzleID(): string {
  return globalThis.crypto?.randomUUID?.() ?? `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

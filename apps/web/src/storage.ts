import type { BlendMode } from '@ai-sketch/shared/blend-modes';
import type { BoundingBox } from './boundingBoxes';

/** This device's view of the document's server copy (see serverDocuments.ts). */
export interface ServerSync {
  /** Server revision this device last saved or downloaded. */
  revision: number;
  savedAt: string;
  /** Edited on this device since then. */
  modified: boolean;
}
export interface SavedDocument {
  id: string;
  server?: ServerSync;
  title: string;
  width: number;
  height: number;
  updatedAt: number;
  thumbnail?: Blob;
  boundingBoxes?: BoundingBox[];
  boundingBoxesVisible?: boolean;
  layers: {
    id: string;
    name: string;
    visible: boolean;
    opacity: number;
    blendMode?: BlendMode;
    image: Blob;
  }[];
}

const DB_NAME = 'ai-sketch';
const STORE = 'documents';
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function operation<T>(
  mode: IDBTransactionMode,
  run: (
    store: IDBObjectStore,
    resolve: (value: T) => void,
    reject: (reason: unknown) => void,
  ) => void,
): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    run(transaction.objectStore(STORE), resolve, reject);
    transaction.oncomplete = () => db.close();
    transaction.onerror = () => reject(transaction.error);
  });
}
export function listDocuments(): Promise<SavedDocument[]> {
  return operation('readonly', (store, resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () =>
      resolve((req.result as SavedDocument[]).sort((a, b) => b.updatedAt - a.updatedAt));
    req.onerror = () => reject(req.error);
  });
}
export function getDocument(id: string): Promise<SavedDocument | undefined> {
  return operation('readonly', (store, resolve, reject) => {
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result as SavedDocument | undefined);
    req.onerror = () => reject(req.error);
  });
}
export function saveDocument(doc: SavedDocument): Promise<void> {
  return operation('readwrite', (store, resolve, reject) => {
    const req = store.put(doc);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
export function deleteDocument(id: string): Promise<void> {
  return operation('readwrite', (store, resolve, reject) => {
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

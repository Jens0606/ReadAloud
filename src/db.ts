import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { DocMeta, DocText } from './types';

interface ReadAloudDB extends DBSchema {
  docs: { key: string; value: DocMeta };
  files: { key: string; value: { id: string; blob: Blob } };
  texts: { key: string; value: DocText };
  settings: { key: string; value: unknown };
}

let dbp: Promise<IDBPDatabase<ReadAloudDB>> | null = null;

export function db(): Promise<IDBPDatabase<ReadAloudDB>> {
  if (!dbp) {
    dbp = openDB<ReadAloudDB>('readaloud', 1, {
      upgrade(d) {
        d.createObjectStore('docs', { keyPath: 'id' });
        d.createObjectStore('files', { keyPath: 'id' });
        d.createObjectStore('texts', { keyPath: 'id' });
        d.createObjectStore('settings');
      },
    });
  }
  return dbp;
}

export async function listDocs(): Promise<DocMeta[]> {
  const docs = await (await db()).getAll('docs');
  return docs.sort(
    (a, b) => (b.lastOpenedAt ?? b.createdAt) - (a.lastOpenedAt ?? a.createdAt),
  );
}

export async function getDoc(id: string) {
  return (await db()).get('docs', id);
}

export async function getText(id: string) {
  return (await db()).get('texts', id);
}

export async function getFile(id: string) {
  return (await db()).get('files', id);
}

export async function saveNewDoc(meta: DocMeta, blob: Blob, text: DocText) {
  const d = await db();
  const tx = d.transaction(['docs', 'files', 'texts'], 'readwrite');
  await Promise.all([
    tx.objectStore('docs').put(meta),
    tx.objectStore('files').put({ id: meta.id, blob }),
    tx.objectStore('texts').put(text),
    tx.done,
  ]);
}

export async function updateDoc(id: string, patch: Partial<DocMeta>) {
  const d = await db();
  const tx = d.transaction('docs', 'readwrite');
  const cur = await tx.store.get(id);
  if (cur) await tx.store.put({ ...cur, ...patch, id });
  await tx.done;
}

export async function deleteDoc(id: string) {
  const d = await db();
  const tx = d.transaction(['docs', 'files', 'texts'], 'readwrite');
  await Promise.all([
    tx.objectStore('docs').delete(id),
    tx.objectStore('files').delete(id),
    tx.objectStore('texts').delete(id),
    tx.done,
  ]);
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const v = await (await db()).get('settings', key);
  return v === undefined ? fallback : (v as T);
}

export async function setSetting(key: string, value: unknown) {
  await (await db()).put('settings', value, key);
}

/** Ask the browser not to clear our data when the device is low on space. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

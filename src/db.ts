import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Annotation, DocMeta, DocText } from './types';

interface ReadAloudDB extends DBSchema {
  docs: { key: string; value: DocMeta };
  files: { key: string; value: { id: string; blob: Blob } };
  texts: { key: string; value: DocText };
  settings: { key: string; value: unknown };
  /** Prepared speech, key "docId|voiceId|sentenceIndex". */
  audio: { key: string; value: StoredClip };
  annotations: { key: string; value: Annotation; indexes: { docId: string } };
}

export interface StoredClip {
  blob: Blob;
  duration: number;
  /** phoneme count per word (timing fallback) */
  words: number[];
  /** exact word timings when the voice reports them */
  wordTimes?: [number, number][];
  /** length of the sentence text it was made from (detects changed text) */
  textLength: number;
  /** fingerprint of what was spoken, when that is not the sentence as written (see Spoken.key) */
  sp?: string;
}

let dbp: Promise<IDBPDatabase<ReadAloudDB>> | null = null;

export function db(): Promise<IDBPDatabase<ReadAloudDB>> {
  if (!dbp) {
    dbp = openDB<ReadAloudDB>('readaloud', 3, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) {
          d.createObjectStore('docs', { keyPath: 'id' });
          d.createObjectStore('files', { keyPath: 'id' });
          d.createObjectStore('texts', { keyPath: 'id' });
          d.createObjectStore('settings');
        }
        if (oldVersion < 2) d.createObjectStore('audio');
        if (oldVersion < 3) d.createObjectStore('annotations', { keyPath: 'id' }).createIndex('docId', 'docId');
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
  const tx = d.transaction(['docs', 'files', 'texts', 'audio', 'annotations'], 'readwrite');
  const annKeys = await tx.objectStore('annotations').index('docId').getAllKeys(id);
  await Promise.all([
    tx.objectStore('docs').delete(id),
    tx.objectStore('files').delete(id),
    tx.objectStore('texts').delete(id),
    tx.objectStore('audio').delete(IDBKeyRange.bound(`${id}|`, `${id}|\uffff`)),
    ...annKeys.map((k) => tx.objectStore('annotations').delete(k)),
    tx.done,
  ]);
}

// ----- highlights and comments -----

export async function listAnnotations(docId: string): Promise<Annotation[]> {
  return (await db()).getAllFromIndex('annotations', 'docId', docId);
}

export async function putAnnotation(a: Annotation) {
  await (await db()).put('annotations', a);
}

export async function deleteAnnotation(id: string) {
  await (await db()).delete('annotations', id);
}

export async function putText(text: DocText) {
  await (await db()).put('texts', text);
}

// ----- prepared speech -----

const clipKey = (doc: string, voice: string, i: number) => `${doc}|${voice}|${i}`;

export async function getClip(doc: string, voice: string, i: number) {
  return (await db()).get('audio', clipKey(doc, voice, i));
}

export async function putClip(doc: string, voice: string, i: number, clip: StoredClip) {
  await (await db()).put('audio', clip, clipKey(doc, voice, i));
}

/** Sentence indices already prepared for a document and voice. */
export async function preparedSet(doc: string, voice: string): Promise<Set<number>> {
  const keys = await (await db()).getAllKeys('audio', IDBKeyRange.bound(`${doc}|${voice}|`, `${doc}|${voice}|\uffff`));
  return new Set(keys.map((k) => Number(String(k).split('|')[2])));
}

export async function deleteAudio(doc: string, voice?: string) {
  const prefix = voice ? `${doc}|${voice}|` : `${doc}|`;
  await (await db()).delete('audio', IDBKeyRange.bound(prefix, `${prefix}\uffff`));
}

/** Bytes of prepared speech kept for each document (the website; the app keeps its audio in files). */
export async function audioUsage(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let cursor = await (await db()).transaction('audio').store.openCursor();
  while (cursor) {
    const doc = String(cursor.key).split('|')[0];
    out.set(doc, (out.get(doc) ?? 0) + (cursor.value.blob?.size ?? 0));
    cursor = await cursor.continue();
  }
  return out;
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

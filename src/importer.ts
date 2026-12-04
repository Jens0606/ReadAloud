import { extractPdf, type ExtractProgress } from './extract';
import { db, getDoc, getFile, saveNewDoc } from './db';
import { settings } from './settings';
import { GEOMETRY_VERSION, type DocMeta } from './types';

async function sha256(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

function titleFromFileName(name: string): string {
  return name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

export type ImportOutcome =
  | { kind: 'added'; meta: DocMeta }
  | { kind: 'duplicate'; meta: DocMeta }
  | { kind: 'empty'; meta: DocMeta };

export async function importPdf(
  file: File,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
): Promise<ImportOutcome> {
  const data = await file.arrayBuffer();
  const id = await sha256(data);
  const existing = await getDoc(id);
  if (existing) return { kind: 'duplicate', meta: existing };

  const res = await extractPdf(data, onProgress, onOcrNeeded);
  const charCount = res.pages.reduce((n, p) => n + p.paragraphs.reduce((m, s) => m + s.length, 0), 0);
  const meta: DocMeta = {
    id,
    title: res.title ?? titleFromFileName(file.name),
    fileName: file.name,
    size: file.size,
    pageCount: res.pageCount,
    createdAt: Date.now(),
    lastOpenedAt: null,
    progress: 0,
    position: 0,
    ocrPages: res.ocrPages,
    charCount,
    cover: res.cover ?? undefined,
    // New documents open as text with bionic reading, unless that was switched off
    // (a document without any text always shows its pages).
    ...(settings().bionicDefault ? { view: charCount > 0 ? 'text' as const : 'pages' as const, bionic: true } : { bionic: false }),
  };
  await saveNewDoc(meta, new Blob([data], { type: 'application/pdf' }), { id, pages: res.pages, geom: GEOMETRY_VERSION });
  return { kind: charCount === 0 ? 'empty' : 'added', meta };
}

/** Re-runs text extraction on a stored PDF (e.g. after the extractor improves). */
export async function reextract(
  id: string,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
): Promise<DocMeta> {
  const [meta, file] = await Promise.all([getDoc(id), getFile(id)]);
  if (!meta || !file) throw new Error('Document not found');
  const res = await extractPdf(await file.blob.arrayBuffer(), onProgress, onOcrNeeded);
  const charCount = res.pages.reduce((n, p) => n + p.paragraphs.reduce((m, s) => m + s.length, 0), 0);
  const updated: DocMeta = { ...meta, pageCount: res.pageCount, ocrPages: res.ocrPages, charCount, cover: res.cover ?? meta.cover };
  const d = await db();
  const tx = d.transaction(['docs', 'texts'], 'readwrite');
  await Promise.all([
    tx.objectStore('docs').put(updated),
    tx.objectStore('texts').put({ id, pages: res.pages, geom: GEOMETRY_VERSION }),
    tx.done,
  ]);
  return updated;
}

import { extractPdf, type ExtractProgress } from './extract';
import { getDoc, saveNewDoc } from './db';
import type { DocMeta } from './types';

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
  };
  await saveNewDoc(meta, new Blob([data], { type: 'application/pdf' }), { id, pages: res.pages });
  return { kind: charCount === 0 ? 'empty' : 'added', meta };
}

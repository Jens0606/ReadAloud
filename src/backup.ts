// Backup and restore.
//
// A backup is one ZIP file with everything that would be painful to lose:
// the documents themselves, where you were in each, bookmarks, highlights,
// drawings and notes, folders and settings. Prepared audio is left out: it is
// by far the largest part and can be made again.
//
// Restoring never removes anything: documents the tablet does not have are
// added, and for documents it already has the two sides are combined.
import { getDoc, getFile, getSetting, getText, listAnnotations, listDocs, putAnnotation, saveNewDoc, setSetting, updateDoc } from './db';
import { cleanMeanings, replaceSettings, settings, updateSettings, type Settings } from './settings';
import { EXT, MIME, SOURCES } from './sources/kinds';
import { RUN_FIELDS, sourceOf, type Annotation, type Bookmark, type DocMeta, type DocText, type MarkKind, type PageText, type SourceKind } from './types';
import { buildZip, readZip, ZipError, type ZipEntry, type ZipInput } from './zip';

export const BACKUP_FORMAT = 1;
const MANIFEST = 'ReadAloud backup.json';
const SETTINGS = 'settings.json';
const README = 'How to use this backup.txt';

export interface BackupDoc {
  id: string;
  title: string;
  pages: number;
  /** size of the PDF in bytes */
  size: number;
  /** highlights, drawings and notes */
  marks: number;
  /** where the PDF sits in the ZIP */
  file: string;
}

export interface BackupManifest {
  app: 'ReadAloud';
  format: number;
  createdAt: number;
  /** the version of ReadAloud that made it */
  version: string;
  documents: BackupDoc[];
}

/** A problem with a backup file, worded for the reader. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num = (v: unknown, fallback: number) => (isNum(v) ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

function fileNameFor(title: string, taken: Set<string>, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Document';
  let name = base;
  for (let n = 2; taken.has((name + ext).toLowerCase()); n++) name = `${base} (${n})`;
  taken.add((name + ext).toLowerCase());
  return `documents/${name}${ext}`;
}

function textJson(text: DocText): string {
  return JSON.stringify({
    id: text.id,
    geom: text.geom,
    headings: text.headings,
    pages: text.pages.map((p) => ({ page: p.page, paragraphs: p.paragraphs, ocr: p.ocr, w: p.w, h: p.h, runs: p.runs?.length ?? 0 })),
  });
}

/** All pages' text positions, one after the other (little-endian floats, as every tablet and computer stores them). */
function runsBytes(text: DocText): Uint8Array {
  const total = text.pages.reduce((n, p) => n + (p.runs?.length ?? 0), 0);
  const all = new Float32Array(total);
  let at = 0;
  for (const p of text.pages) {
    if (!p.runs) continue;
    all.set(p.runs, at);
    at += p.runs.length;
  }
  return new Uint8Array(all.buffer);
}

function dateStamp(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Packs the whole library into one ZIP file. */
export async function createBackup(onProgress?: (fraction: number) => void): Promise<{ blob: Blob; fileName: string; manifest: BackupManifest }> {
  const docs = await listDocs();
  const taken = new Set<string>();
  const list: BackupDoc[] = [];
  const inputs: ZipInput[] = [];
  // The text of one document is fetched once for its two entries, then let go.
  let held: { id: string; text: DocText | undefined } | null = null;
  const textOf = async (id: string) => {
    if (held?.id !== id) held = { id, text: await getText(id) };
    return held.text ?? { id, pages: [] };
  };

  for (const d of docs) {
    const file = await getFile(d.id);
    if (!file) continue;
    const marks = await listAnnotations(d.id);
    const path = fileNameFor(d.title, taken, EXT[sourceOf(d)]);
    list.push({ id: d.id, title: d.title, pages: d.pageCount, size: file.blob.size, marks: marks.length, file: path });
    const { cover, ...meta } = d;
    const hasCover = cover instanceof Blob;
    inputs.push({ name: path, data: file.blob });
    inputs.push({ name: `data/${d.id}/doc.json`, data: JSON.stringify({ ...meta, coverType: hasCover ? cover.type : undefined }), compress: true });
    if (hasCover) inputs.push({ name: `data/${d.id}/cover`, data: cover });
    inputs.push({ name: `data/${d.id}/marks.json`, data: JSON.stringify(marks), compress: true });
    inputs.push({ name: `data/${d.id}/text.json`, data: async () => textJson(await textOf(d.id)), compress: true, weight: d.charCount + 1 });
    inputs.push({ name: `data/${d.id}/runs.bin`, data: async () => runsBytes(await textOf(d.id)), compress: true, weight: d.charCount * 2 + 1 });
  }

  const now = new Date();
  const manifest: BackupManifest = {
    app: 'ReadAloud',
    format: BACKUP_FORMAT,
    createdAt: now.getTime(),
    version: String(import.meta.env?.VITE_BUILD ?? 'dev'),
    documents: list,
  };
  const readme =
    'This is a backup made by ReadAloud.\r\n\r\n' +
    'To bring it back: open ReadAloud, tap the “Storage and backup” button in the library,\r\n' +
    'then “Restore from a backup file”, and choose this file. Nothing already in ReadAloud is removed.\r\n\r\n' +
    'The folder “documents” holds your documents as files (PDF, Word, e-book, text); they can also be opened without ReadAloud.\r\n' +
    'The folder “data” holds your reading positions, bookmarks, highlights and notes.\r\n\r\n' +
    'This file contains your documents. Keep it only where those documents are allowed to be.\r\n';
  const blob = await buildZip([
    { name: MANIFEST, data: JSON.stringify(manifest, null, 1) },
    { name: README, data: readme },
    { name: SETTINGS, data: JSON.stringify(settings()), compress: true },
    ...inputs,
  ], onProgress, { now });
  return { blob, fileName: `ReadAloud backup ${dateStamp(now)}.zip`, manifest };
}

export interface LastBackup {
  at: number;
  documents: number;
  marks: number;
}

/** Remembers that a backup was saved (shown as “Last backup: …”). */
export async function noteBackupSaved(m: BackupManifest) {
  const info: LastBackup = { at: m.createdAt, documents: m.documents.length, marks: m.documents.reduce((n, d) => n + d.marks, 0) };
  await setSetting('backup', info);
}

export function lastBackup(): Promise<LastBackup | null> {
  return getSetting<LastBackup | null>('backup', null);
}

export interface OpenedBackup {
  manifest: BackupManifest;
  entries: Map<string, ZipEntry>;
  /** documents this tablet does not have yet */
  fresh: BackupDoc[];
  /** documents it already has (their bookmarks, marks and position are combined) */
  known: BackupDoc[];
  hasSettings: boolean;
}

const NOT_A_BACKUP = 'This file is not a ReadAloud backup. Backups are called “ReadAloud backup” followed by a date, and end in .zip.';

/** Opens a backup file and reports what is in it, without changing anything. */
export async function openBackup(file: Blob): Promise<OpenedBackup> {
  // Some file providers hand over a file without saying how large it is; reading it whole still works.
  if (file.size === 0) {
    try {
      file = new Blob([await new Response(file).arrayBuffer()]);
    } catch { /* reported below as not a backup */ }
  }
  let list: ZipEntry[];
  try {
    list = await readZip(file);
  } catch (e) {
    if (e instanceof ZipError && file.size > 4 && new Uint8Array(await file.slice(0, 2).arrayBuffer()).join() === '80,75') {
      throw new BackupError('This backup file is incomplete or damaged. It may be a copy that was cut short; try the original file.');
    }
    throw new BackupError(NOT_A_BACKUP);
  }
  const entries = new Map(list.map((e) => [e.name, e]));
  const entry = entries.get(MANIFEST);
  if (!entry) throw new BackupError(NOT_A_BACKUP);
  let raw: Partial<BackupManifest>;
  try {
    raw = JSON.parse(await entry.text());
  } catch {
    throw new BackupError('This backup file is damaged and cannot be read.');
  }
  if (!raw || raw.app !== 'ReadAloud' || !isNum(raw.format) || !Array.isArray(raw.documents)) throw new BackupError(NOT_A_BACKUP);
  if (raw.format > BACKUP_FORMAT) {
    throw new BackupError('This backup was made with a newer version of ReadAloud. Update ReadAloud first, then restore it.');
  }
  const seen = new Set<string>();
  const documents: BackupDoc[] = [];
  for (const d of raw.documents as Partial<BackupDoc>[]) {
    if (!d || typeof d.id !== 'string' || !/^[0-9a-f]{32}$/.test(d.id) || seen.has(d.id) || typeof d.file !== 'string') continue;
    seen.add(d.id);
    documents.push({ id: d.id, title: str(d.title, 'Untitled'), pages: num(d.pages, 0), size: num(d.size, 0), marks: num(d.marks, 0), file: d.file });
  }
  const manifest: BackupManifest = { app: 'ReadAloud', format: raw.format, createdAt: num(raw.createdAt, 0), version: str(raw.version, ''), documents };
  const have = new Set((await listDocs()).map((d) => d.id));
  return {
    manifest,
    entries,
    fresh: documents.filter((d) => !have.has(d.id)),
    known: documents.filter((d) => have.has(d.id)),
    hasSettings: entries.has(SETTINGS),
  };
}

// ----- reading a backup's records (they are checked, as the file could have been edited) -----

type SavedMeta = DocMeta & { coverType?: string };

function cleanBookmarks(raw: unknown): Bookmark[] {
  if (!Array.isArray(raw)) return [];
  const out: Bookmark[] = [];
  for (const b of raw as Partial<Bookmark>[]) {
    if (!b || typeof b.id !== 'string' || !isNum(b.page)) continue;
    out.push({ id: b.id, page: b.page, sentence: num(b.sentence, 0), name: str(b.name, ''), quote: str(b.quote, ''), createdAt: num(b.createdAt, 0) });
  }
  return out;
}

function cleanMeta(raw: Record<string, unknown>, info: BackupDoc): SavedMeta {
  const meta: SavedMeta = {
    id: info.id,
    title: str(raw.title, info.title).slice(0, 300) || 'Untitled',
    fileName: str(raw.fileName, 'document.pdf'),
    size: num(raw.size, info.size),
    pageCount: num(raw.pageCount, info.pages),
    createdAt: num(raw.createdAt, Date.now()),
    lastOpenedAt: isNum(raw.lastOpenedAt) ? raw.lastOpenedAt : null,
    progress: Math.min(1, Math.max(0, num(raw.progress, 0))),
    position: Math.max(0, Math.floor(num(raw.position, 0))),
    ocrPages: num(raw.ocrPages, 0),
    charCount: num(raw.charCount, 0),
  };
  const bookmarks = cleanBookmarks(raw.bookmarks);
  if (bookmarks.length) meta.bookmarks = bookmarks;
  if (raw.view === 'pages' || raw.view === 'text') meta.view = raw.view;
  if (typeof raw.bionic === 'boolean') meta.bionic = raw.bionic;
  const folder = str(raw.folder, '').trim().slice(0, 60);
  if (folder) meta.folder = folder;
  if (typeof raw.coverType === 'string') meta.coverType = raw.coverType;
  if (SOURCES.includes(raw.source as SourceKind) && raw.source !== 'pdf') meta.source = raw.source as SourceKind;
  if (typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url)) meta.url = raw.url.slice(0, 2000);
  return meta;
}

const KINDS: MarkKind[] = ['highlight', 'underline', 'strike', 'ink', 'note'];

function cleanMark(raw: Record<string, unknown>, docId: string): Annotation | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const ranges = (Array.isArray(raw.ranges) ? raw.ranges : [])
    .filter((r) => r && isNum(r.p) && isNum(r.s) && isNum(r.e))
    .map((r) => ({ p: r.p as number, s: r.s as number, e: r.e as number }));
  const a: Annotation = {
    id: raw.id,
    docId,
    ranges,
    color: str(raw.color, '#ffe066'),
    comment: str(raw.comment, ''),
    quote: str(raw.quote, ''),
    page: num(raw.page, 1),
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, num(raw.createdAt, 0)),
  };
  if (KINDS.includes(raw.kind as MarkKind)) a.kind = raw.kind as MarkKind;
  const stroke = raw.stroke as { w?: unknown; pts?: unknown } | undefined;
  if (stroke && Array.isArray(stroke.pts) && stroke.pts.every(isNum)) a.stroke = { w: num(stroke.w, 2), pts: stroke.pts as number[] };
  const at = raw.at as { x?: unknown; y?: unknown } | undefined;
  if (at && isNum(at.x) && isNum(at.y)) a.at = { x: at.x, y: at.y };
  if (a.kind === 'ink' && !a.stroke) return null;
  if (a.kind === 'note' && !a.at) return null;
  if (a.kind !== 'ink' && a.kind !== 'note' && ranges.length === 0) return null;
  return a;
}

function readText(id: string, json: string, runs: Uint8Array): DocText {
  const raw = JSON.parse(json) as { geom?: unknown; pages?: unknown };
  let at = 0;
  const pages: PageText[] = (Array.isArray(raw.pages) ? raw.pages : []).map((p: Record<string, unknown>, i: number) => {
    const page: PageText = {
      page: num(p?.page, i + 1),
      paragraphs: (Array.isArray(p?.paragraphs) ? p.paragraphs : []).map((t: unknown) => str(t, '')),
    };
    if (p?.ocr === true) page.ocr = true;
    if (isNum(p?.w)) page.w = p.w;
    if (isNum(p?.h)) page.h = p.h;
    const n = Math.max(0, Math.floor(num(p?.runs, 0)));
    if (n > 0 && n % RUN_FIELDS === 0 && at + n * 4 <= runs.length) {
      page.runs = new Float32Array(runs.buffer.slice(runs.byteOffset + at, runs.byteOffset + at + n * 4));
    }
    at += n * 4;
    return page;
  });
  const text: DocText = { id, pages };
  if (isNum(raw.geom)) text.geom = raw.geom;
  const headings = (raw as { headings?: unknown }).headings;
  if (Array.isArray(headings)) {
    text.headings = headings
      .filter((x): x is [number, number] => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && isNum(x[1]))
      .map(([para, level]) => [para, Math.max(0, Math.min(2, Math.floor(level)))]);
  }
  return text;
}

async function documentId(pdf: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', pdf as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/**
 * Combines what the tablet has for a document with what the backup holds:
 * the reading position of whichever was opened last, and the bookmarks of both.
 * Returns null when the backup adds nothing.
 */
export function mergeMeta(local: DocMeta, saved: DocMeta): Partial<DocMeta> | null {
  const patch: Partial<DocMeta> = {};
  if ((saved.lastOpenedAt ?? 0) > (local.lastOpenedAt ?? 0)) {
    patch.lastOpenedAt = saved.lastOpenedAt;
    patch.position = saved.position;
    patch.progress = saved.progress;
  }
  const mine = local.bookmarks ?? [];
  const ids = new Set(mine.map((b) => b.id));
  const extra = (saved.bookmarks ?? []).filter((b) => !ids.has(b.id));
  if (extra.length) patch.bookmarks = [...mine, ...extra].sort((a, b) => a.page - b.page || a.sentence - b.sentence || a.createdAt - b.createdAt);
  if (!local.folder && saved.folder) patch.folder = saved.folder;
  return Object.keys(patch).length ? patch : null;
}

export interface RestoreResult {
  /** ids of the documents that were added */
  added: string[];
  /** documents the tablet already had that gained something from the backup */
  updated: number;
  /** highlights, drawings and notes brought back */
  marks: number;
  /** titles of documents that could not be restored (damaged in the file) */
  failed: string[];
  settings: boolean;
}

/** Brings a backup back. Nothing on the tablet is removed. */
export async function restoreBackup(
  b: OpenedBackup,
  options: { settings: boolean },
  onProgress?: (fraction: number, title: string) => void,
): Promise<RestoreResult> {
  const result: RestoreResult = { added: [], updated: 0, marks: 0, failed: [], settings: false };
  const need = (name: string) => {
    const e = b.entries.get(name);
    if (!e) throw new BackupError(`“${name}” is missing from the backup`);
    return e;
  };
  const total = b.manifest.documents.reduce((n, d) => n + d.size + 1, 0) || 1;
  let done = 0;

  for (const info of b.manifest.documents) {
    onProgress?.(done / total, info.title);
    try {
      const saved = cleanMeta(JSON.parse(await need(`data/${info.id}/doc.json`).text()), info);
      const marksEntry = b.entries.get(`data/${info.id}/marks.json`);
      const rawMarks = marksEntry ? JSON.parse(await marksEntry.text()) : [];
      const marks = (Array.isArray(rawMarks) ? rawMarks : []).map((m) => cleanMark(m, info.id)).filter((m): m is Annotation => m !== null);
      const local = await getDoc(info.id);
      if (!local) {
        const pdf = await need(info.file).bytes();
        if ((await documentId(pdf)) !== info.id) throw new BackupError('The document does not match its record');
        const runs = b.entries.get(`data/${info.id}/runs.bin`);
        const text = readText(info.id, await need(`data/${info.id}/text.json`).text(), runs ? await runs.bytes() : new Uint8Array(0));
        const coverEntry = b.entries.get(`data/${info.id}/cover`);
        const { coverType, ...meta } = saved;
        const doc: DocMeta = meta;
        if (coverEntry) doc.cover = new Blob([(await coverEntry.bytes()) as BlobPart], { type: coverType || 'image/jpeg' });
        await saveNewDoc(doc, new Blob([pdf as BlobPart], { type: MIME[sourceOf(doc)] }), text);
        for (const m of marks) await putAnnotation(m);
        result.added.push(info.id);
        result.marks += marks.length;
      } else {
        const patch = mergeMeta(local, saved);
        if (patch) await updateDoc(info.id, patch);
        const mine = new Map((await listAnnotations(info.id)).map((a) => [a.id, a]));
        let gained = 0;
        for (const m of marks) {
          const have = mine.get(m.id);
          if (have && have.updatedAt >= m.updatedAt) continue;
          await putAnnotation(m);
          gained++;
        }
        result.marks += gained;
        if (patch || gained) result.updated++;
      }
    } catch (e) {
      console.warn('[backup] could not restore', info.title, e);
      result.failed.push(info.title);
    }
    done += info.size + 1;
  }
  onProgress?.(1, '');

  if (options.settings && b.hasSettings) {
    try {
      const saved = JSON.parse(await need(SETTINGS).text()) as Partial<Settings>;
      if (saved && typeof saved === 'object') {
        await replaceSettings(saved);
        result.settings = true;
      }
    } catch (e) {
      console.warn('[backup] could not restore the settings', e);
    }
  } else if (b.hasSettings) {
    // What the colours mean belongs to the marks: it comes back even when the other settings stay as they are.
    try {
      const saved = cleanMeanings((JSON.parse(await need(SETTINGS).text()) as Partial<Settings>)?.colorMeanings);
      const mine = settings().colorMeanings;
      if (Object.keys(saved).some((c) => !mine[c])) updateSettings({ colorMeanings: { ...saved, ...mine } });
    } catch { /* the marks are back; their colours simply have no names */ }
  }
  // Every folder a document sits in is listed (the list may come from the backup's settings or from here).
  const folders = [...settings().folders];
  for (const d of await listDocs()) if (d.folder && !folders.includes(d.folder)) folders.push(d.folder);
  if (folders.length !== settings().folders.length) updateSettings({ folders });
  return result;
}

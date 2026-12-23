// Adds documents to the library: PDFs, Word files, e-books, text files, text
// that was pasted, web articles and photos of pages. Whatever the source, the
// result is the same: a stored file, its text page by page, and a library card.
import { extractPdf, type ExtractProgress } from './extract';
import { db, getDoc, getFile, getText, saveNewDoc } from './db';
import { isApp } from './platform';
import { safeFileName } from './files';
import { settings } from './settings';
import { GEOMETRY_VERSION, sourceOf, type DocMeta, type DocText, type SourceKind } from './types';
import { readZip } from './zip';
import { readArticle } from './sources/article';
import { textBlocks, type Block } from './sources/blocks';
import { pictureCover, titleCover } from './sources/cover';
import { readDocx, SourceError } from './sources/docx';
import { readEpub } from './sources/epub';
import { MIME } from './sources/kinds';
import { paginate, type Paginated } from './sources/paginate';
import { picturesToPdf } from './sources/pictures';
import { blocksToText, charsetOf, decodeText, titleFromText } from './sources/textfile';
import { fetchPage } from './sources/web';

export { SourceError };

async function sha256(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const EXTENSIONS = /\.(pdf|docx|epub|txt|text|md|markdown|html?|xhtml)$/i;

export function titleFromFileName(name: string): string {
  return name.replace(EXTENSIONS, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

export type ImportOutcome =
  | { kind: 'added'; meta: DocMeta }
  | { kind: 'duplicate'; meta: DocMeta }
  | { kind: 'empty'; meta: DocMeta };

// ---------- what kind of file is it? ----------

export type FileKind = 'pdf' | 'docx' | 'epub' | 'text' | 'html' | 'picture' | 'backup' | 'old' | 'unknown';

/** Judged by the name first (tablets often report a vague type), then by the reported type. */
export function kindOfFile(file: { name: string; type: string }): FileKind {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (/\.pdf$/.test(name)) return 'pdf';
  if (/\.docx$/.test(name)) return 'docx';
  if (/\.epub$/.test(name)) return 'epub';
  if (/\.(txt|text|md|markdown)$/.test(name)) return 'text';
  if (/\.(html?|xhtml)$/.test(name)) return 'html';
  if (/\.(jpe?g|png|webp|gif|bmp|heic|heif)$/.test(name)) return 'picture';
  if (/\.zip$/.test(name)) return 'backup';
  if (/\.(doc|rtf|odt|pages|wps|mobi|azw3?|kfx|djvu|xps|pptx?|xlsx?)$/.test(name)) return 'old';
  if (type === 'application/pdf') return 'pdf';
  if (type === MIME.docx) return 'docx';
  if (type === MIME.epub) return 'epub';
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (type.startsWith('text/')) return 'text';
  if (type.startsWith('image/')) return 'picture';
  if (type === 'application/zip' || type === 'application/x-zip-compressed') return 'backup';
  if (type === 'application/msword' || type === 'application/rtf' || type === 'application/vnd.oasis.opendocument.text') return 'old';
  return 'unknown';
}

/** A file without a telling name or type: look at how it begins and, for packed files, at what is inside. */
export async function sniffKind(file: Blob): Promise<FileKind> {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const starts = (...b: number[]) => b.every((v, i) => head[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (starts(0xff, 0xd8, 0xff) || starts(0x89, 0x50, 0x4e, 0x47)) return 'picture';
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return 'old';
  if (starts(0x50, 0x4b)) {
    try {
      const names = new Set((await readZip(file)).map((e) => e.name));
      if (names.has('word/document.xml')) return 'docx';
      if (names.has('META-INF/container.xml')) return 'epub';
      return 'backup';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

export function whyNot(kind: FileKind, name: string): string {
  if (kind === 'old') {
    if (/\.(doc|rtf|odt|pages|wps)$/i.test(name)) return `“${name}” is in a format ReadAloud cannot read. Open it in your word processor and save it as Word (.docx) or PDF, then add that file.`;
    if (/\.(mobi|azw3?|kfx)$/i.test(name)) return `“${name}” is a Kindle book, which ReadAloud cannot read. E-books in the EPUB format (without copy protection) work.`;
    return `“${name}” is in a format ReadAloud cannot read. PDF, Word (.docx), EPUB, text files and pictures of pages work.`;
  }
  return `“${name}” is not a kind of file ReadAloud can read. PDF, Word (.docx), EPUB, text files and pictures of pages work.`;
}

// ---------- PDF ----------

export async function importPdf(
  file: File,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
  title?: string,
  signal?: AbortSignal,
): Promise<ImportOutcome> {
  const data = await file.arrayBuffer();
  const id = await sha256(data);
  const existing = await getDoc(id);
  if (existing) return { kind: 'duplicate', meta: existing };

  const res = await extractPdf(data, onProgress, onOcrNeeded, undefined, signal);
  const charCount = res.pages.reduce((n, p) => n + p.paragraphs.reduce((m, s) => m + s.length, 0), 0);
  const meta: DocMeta = {
    id,
    title: title ?? res.title ?? titleFromFileName(file.name),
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
  await saveNewDoc(meta, new Blob([data], { type: MIME.pdf }), { id, pages: res.pages, geom: GEOMETRY_VERSION });
  return { kind: charCount === 0 ? 'empty' : 'added', meta };
}

// ---------- everything that is text without fixed pages ----------

type TextKind = Exclude<SourceKind, 'pdf'>;

interface ReadResult {
  title: string | null;
  /** a line for the foot of the cover (author, site) */
  under?: string | null;
  paged: Paginated;
  picture?: Blob | null;
}

/** Reads a stored file of one of the text kinds into pages. Used when adding and when the text is read again. */
async function readStored(source: TextKind, blob: Blob, fileName: string): Promise<ReadResult> {
  if (source === 'docx') {
    const r = await readDocx(blob);
    return { title: r.title, paged: paginate(r.blocks, { fixed: r.realPages }) };
  }
  if (source === 'epub') {
    const r = await readEpub(blob);
    return { title: r.title, under: r.author, paged: paginate(r.blocks), picture: r.cover };
  }
  const text = decodeText(new Uint8Array(await blob.arrayBuffer()));
  return { title: null, paged: paginate(textBlocks(text, { markdown: /\.(md|markdown)$/i.test(fileName) })) };
}

const NO_TEXT = 'No readable text was found in it.';

async function addTextDoc(o: {
  stored: Blob;
  fileName: string;
  source: TextKind;
  /** the title to use when the file does not carry one of its own */
  title: string;
  /** a title that wins over the file's own (typed by the reader) */
  forceTitle?: string | null;
  url?: string;
  under?: string | null;
}): Promise<ImportOutcome> {
  const id = await sha256(await o.stored.arrayBuffer());
  const existing = await getDoc(id);
  if (existing) return { kind: 'duplicate', meta: existing };

  const read = await readStored(o.source, o.stored, o.fileName);
  if (read.paged.charCount === 0) throw new SourceError(NO_TEXT);
  const title = (o.forceTitle || read.title || o.title).slice(0, 200);
  const cover = (read.picture ? await pictureCover(read.picture) : undefined) ?? (await titleCover(title, o.source, o.under ?? read.under));
  const meta: DocMeta = {
    id,
    title,
    fileName: o.fileName,
    size: o.stored.size,
    pageCount: read.paged.pages.length,
    createdAt: Date.now(),
    lastOpenedAt: null,
    progress: 0,
    position: 0,
    ocrPages: 0,
    charCount: read.paged.charCount,
    cover,
    view: 'text',
    bionic: settings().bionicDefault,
    source: o.source,
    ...(o.url ? { url: o.url } : {}),
  };
  const text: DocText = { id, pages: read.paged.pages, geom: GEOMETRY_VERSION, headings: read.paged.headings };
  await saveNewDoc(meta, o.stored, text);
  return { kind: 'added', meta };
}

export function importDocx(file: File): Promise<ImportOutcome> {
  return addTextDoc({ stored: new Blob([file], { type: MIME.docx }), fileName: file.name, source: 'docx', title: titleFromFileName(file.name) });
}

export function importEpub(file: File): Promise<ImportOutcome> {
  return addTextDoc({ stored: new Blob([file], { type: MIME.epub }), fileName: file.name, source: 'epub', title: titleFromFileName(file.name) });
}

/** A text file as it is (.txt, .md). */
export function importTextFile(file: File): Promise<ImportOutcome> {
  return addTextDoc({ stored: new Blob([file], { type: MIME.text }), fileName: file.name, source: 'text', title: titleFromFileName(file.name), forceTitle: titleFromFileName(file.name) });
}

/** Text made into a document: what was pasted, or the article taken from a web page. */
async function importBlocks(blocks: Block[], o: { title?: string | null; source: 'text' | 'web'; url?: string; under?: string | null }): Promise<ImportOutcome> {
  if (blocks.reduce((n, b) => n + b.text.length, 0) === 0) throw new SourceError(NO_TEXT);
  const title = (o.title?.trim() || titleFromText(blocks)).slice(0, 200);
  // The document is always made from the stored text itself, so reading that text again gives the very same document.
  const stored = new Blob([blocksToText(blocks)], { type: MIME.text });
  return addTextDoc({ stored, fileName: `${safeFileName(title)}.txt`, source: o.source, title, forceTitle: title, url: o.url, under: o.under });
}

export function importText(text: string, title?: string | null): Promise<ImportOutcome> {
  return importBlocks(textBlocks(text), { title, source: 'text' });
}

/** A web page (fetched, or an .html file): its article becomes the document. */
export function importHtml(html: string, url?: string, fallbackTitle?: string): Promise<ImportOutcome> {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const article = readArticle(page);
  let host: string | null = null;
  try { host = url ? new URL(url).hostname.replace(/^www\./, '') : null; } catch { /* no address */ }
  return importBlocks(article.blocks, { title: article.title ?? fallbackTitle ?? host, source: 'web', url, under: article.site ?? host });
}

/** Photos of pages: one document, a page per photo; the text is recognised from the pictures. */
export async function importPictures(
  pictures: Blob[],
  title: string,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
  signal?: AbortSignal,
): Promise<ImportOutcome> {
  const pdf = await picturesToPdf(pictures, title, (done, total) =>
    onProgress({ phase: 'text', page: Math.min(done + 1, total), total, message: `Preparing picture ${Math.min(done + 1, total)} of ${total}…` }));
  const file = new File([pdf as BlobPart], `${safeFileName(title)}.pdf`, { type: MIME.pdf });
  return importPdf(file, onProgress, onOcrNeeded, title, signal);
}

/** One file of any kind ReadAloud reads (pictures and backups are handled by the caller). */
export async function importFile(
  file: File,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
  signal?: AbortSignal,
): Promise<ImportOutcome> {
  let kind = kindOfFile(file);
  if (kind === 'unknown') kind = await sniffKind(file);
  switch (kind) {
    case 'pdf': return importPdf(file, onProgress, onOcrNeeded, undefined, signal);
    case 'docx': return importDocx(file);
    case 'epub': return importEpub(file);
    case 'text': return importTextFile(file);
    case 'html': {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return importHtml(decodeText(bytes, charsetOf(null, bytes)), undefined, titleFromFileName(file.name));
    }
    case 'picture': return importPictures([file], titleFromFileName(file.name), onProgress, onOcrNeeded, signal);
    default: throw new SourceError(whyNot(kind, file.name));
  }
}

/** A web address: the article on that page, or the PDF, Word file or e-book it points to. */
export async function importFromWeb(
  address: string,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
): Promise<ImportOutcome> {
  const got = await fetchPage(address);
  if (got.kind === 'file') return importFile(new File([got.bytes as BlobPart], got.name, { type: got.mime }), onProgress, onOcrNeeded);
  if (got.kind === 'text') {
    let name = 'Text from the web';
    try { name = titleFromFileName(decodeURIComponent(new URL(got.url).pathname.split('/').pop() || '')) || new URL(got.url).hostname; } catch { /* keep */ }
    return importBlocks(textBlocks(got.text), { title: name, source: 'web', url: got.url });
  }
  return importHtml(got.html, got.url);
}

// ---------- reading the text again ----------

/** Re-runs text extraction on a stored document (e.g. after the extractor improves). */
export async function reextract(
  id: string,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded: (pages: number) => void,
  /** true: scanned pages are recognised again (the "Read the text again" menu); otherwise earlier results are reused. */
  redoOcr = false,
  signal?: AbortSignal,
): Promise<DocMeta> {
  const [meta, file] = await Promise.all([getDoc(id), getFile(id)]);
  const before = await getText(id).catch(() => undefined);
  if (!meta || !file) throw new Error('Document not found');
  const source = sourceOf(meta);
  let updated: DocMeta;
  let text: DocText;
  if (source === 'pdf') {
    const reuse = new Map<number, import('./types').PageText>();
    if (!redoOcr && before) for (const pg of before.pages) if (pg.ocr) reuse.set(pg.page, pg);
    const res = await extractPdf(await file.blob.arrayBuffer(), onProgress, onOcrNeeded, reuse, signal);
    const charCount = res.pages.reduce((n, p) => n + p.paragraphs.reduce((m, s) => m + s.length, 0), 0);
    updated = { ...meta, pageCount: res.pageCount, ocrPages: res.ocrPages, charCount, cover: res.cover ?? meta.cover };
    text = { id, pages: res.pages, geom: GEOMETRY_VERSION };
  } else {
    const read = await readStored(source, file.blob, meta.fileName);
    if (read.paged.charCount === 0) throw new SourceError(NO_TEXT);
    updated = { ...meta, pageCount: read.paged.pages.length, charCount: read.paged.charCount };
    text = { id, pages: read.paged.pages, geom: GEOMETRY_VERSION, headings: read.paged.headings };
  }
  // Audio already prepared stays valid for every sentence that still says the same.
  // The plan is written down first, so closing the app half-way cannot lose it.
  const keep = isApp && before ? (await import('./tts/native-prep')).nativePrep : undefined;
  if (keep && before) keep.planRemap(id, before, text);
  try {
    const d = await db();
    const tx = d.transaction(['docs', 'texts'], 'readwrite');
    await Promise.all([tx.objectStore('docs').put(updated), tx.objectStore('texts').put(text), tx.done]);
  } catch (e) {
    keep?.cancelPending(id);
    throw e;
  }
  if (keep) await keep.applyPending(id);
  return updated;
}

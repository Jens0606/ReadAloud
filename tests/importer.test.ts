// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The test browser's own Blob cannot be read as a stream; the real one can (as in every browser).
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

// Reading PDFs needs a real browser; here a PDF "contains" whatever the test says.
vi.mock('../src/extract', () => ({
  extractPdf: vi.fn(async () => ({ title: null, pageCount: 1, ocrPages: 0, cover: null, pages: [{ page: 1, paragraphs: ['Text of the PDF.'] }] })),
}));
vi.mock('../src/sources/web', async (original) => ({ ...(await original<typeof import('../src/sources/web')>()), fetchPage: vi.fn() }));

import { createBackup, openBackup, restoreBackup } from '../src/backup';
import { headingChapters } from '../src/chapters';
import { db, getDoc, getFile, getText, listDocs } from '../src/db';
import {
  importFile, importFromWeb, importText, kindOfFile, reextract, sniffKind, SourceError, titleFromFileName, whyNot,
} from '../src/importer';
import { loadSettings, updateSettings } from '../src/settings';
import { fetchPage } from '../src/sources/web';
import { buildModel } from '../src/textmodel';
import { sourceOf } from '../src/types';
import { buildZip, readZip } from '../src/zip';

const enc = (s: string) => new TextEncoder().encode(s);
const zip = (files: Record<string, string>) => buildZip(Object.entries(files).map(([name, data]) => ({ name, data: enc(data) })));
const file = (data: BlobPart, name: string, type = '') => new File([data], name, { type });
const nothing = () => {};
const sentences = (n: number, about: string) => Array.from({ length: n }, (_, i) => `Sentence ${i + 1} about ${about} goes on for a little while.`).join(' ');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (text: string, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
async function docx(body: string) {
  const blob = await zip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/styles.xml': `<w:styles ${W}><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/></w:style></w:styles>`,
    'word/document.xml': `<w:document ${W}><w:body>${body}</w:body></w:document>`,
  });
  return new Uint8Array(await blob.arrayBuffer());
}
const REPORT = para('Annual report', 'H1') + para(sentences(4, 'the year')) + para('Cash', 'H2') + para(sentences(5, 'cash')) + para('Risk', 'H2') + para(sentences(5, 'risk'));

async function epub() {
  const chapter = (title: string, about: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>${title}</h1><p>${sentences(4, about)}</p></body></html>`;
  const blob = await zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
    'OEBPS/book.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>The Long Voyage</dc:title><dc:creator>Sam Writer</dc:creator></metadata>
      <manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
    'OEBPS/a.xhtml': chapter('Setting out', 'the harbour'),
    'OEBPS/b.xhtml': chapter('Open water', 'the sea'),
  });
  return new Uint8Array(await blob.arrayBuffer());
}

const ARTICLE = `<!doctype html><html><head><title>Rates held steady | The Daily Ledger</title><meta property="og:site_name" content="The Daily Ledger"></head><body>
  <nav><a href="/">Home</a><a href="/markets">Markets</a></nav>
  <article><h1>Rates held steady</h1><p>${sentences(6, 'the decision')}</p><h2>What happens next</h2><p>${sentences(6, 'the outlook')}</p></article>
  <footer>Copyright The Daily Ledger. Subscribe to our newsletter.</footer></body></html>`;

async function wipe() {
  const d = await db();
  for (const s of ['docs', 'files', 'texts', 'settings', 'audio', 'annotations'] as const) await d.clear(s);
  await loadSettings();
}
beforeEach(async () => {
  await wipe();
  vi.mocked(fetchPage).mockReset();
});

const paragraphs = async (id: string) => (await getText(id))!.pages.flatMap((p) => p.paragraphs);

describe('what kind of file is it', () => {
  it('goes by the name first, then by the type the tablet reports', () => {
    const kind = (name: string, type = '') => kindOfFile({ name, type });
    expect(kind('Report.PDF')).toBe('pdf');
    expect(kind('letter.docx', 'application/octet-stream')).toBe('docx');
    expect(kind('book.epub')).toBe('epub');
    expect(kind('notes.txt')).toBe('text');
    expect(kind('plan.md')).toBe('text');
    expect(kind('page.htm')).toBe('html');
    expect(kind('IMG_0001.JPG')).toBe('picture');
    expect(kind('ReadAloud backup 2026-12-05.zip')).toBe('backup');
    expect(kind('old.doc')).toBe('old');
    expect(kind('book.mobi')).toBe('old');
    expect(kind('sheet.xlsx')).toBe('old');
    // no telling name: the type decides
    expect(kind('document', 'application/pdf')).toBe('pdf');
    expect(kind('1000012345', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx');
    expect(kind('download', 'application/epub+zip')).toBe('epub');
    expect(kind('shared', 'text/html')).toBe('html');
    expect(kind('shared', 'text/x-markdown')).toBe('text');
    expect(kind('photo', 'image/heic')).toBe('picture');
    expect(kind('thing', 'application/msword')).toBe('old');
    expect(kind('thing', 'application/octet-stream')).toBe('unknown');
    expect(kind('thing')).toBe('unknown');
  });

  it('looks inside a file that has neither a telling name nor a type', async () => {
    expect(await sniffKind(new Blob([enc('%PDF-1.7 …')]))).toBe('pdf');
    expect(await sniffKind(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])]))).toBe('picture');
    expect(await sniffKind(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10])]))).toBe('picture');
    expect(await sniffKind(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1])]))).toBe('old');
    expect(await sniffKind(new Blob([await docx(REPORT)]))).toBe('docx');
    expect(await sniffKind(new Blob([await epub()]))).toBe('epub');
    expect(await sniffKind(await zip({ 'manifest.json': '{}' }))).toBe('backup');
    expect(await sniffKind(new Blob([enc('PK but not really a packed file')]))).toBe('unknown');
    expect(await sniffKind(new Blob([enc('just some words')]))).toBe('unknown');
    expect(await sniffKind(new Blob([]))).toBe('unknown');
  });

  it('explains in plain words why a file is not taken', () => {
    expect(whyNot('old', 'letter.doc')).toMatch(/save it as Word \(\.docx\) or PDF/);
    expect(whyNot('old', 'novel.azw3')).toMatch(/Kindle book/);
    expect(whyNot('old', 'slides.pptx')).toMatch(/format ReadAloud cannot read/);
    expect(whyNot('unknown', 'thing.bin')).toMatch(/not a kind of file ReadAloud can read/);
    for (const k of ['old', 'unknown'] as const) expect(whyNot(k, 'my file.xyz')).toContain('“my file.xyz”');
  });

  it('makes a title from a file name', () => {
    expect(titleFromFileName('Annual_report_2026.docx')).toBe('Annual report 2026');
    expect(titleFromFileName('notes.final.md')).toBe('notes.final');
    expect(titleFromFileName('.pdf')).toBe('Untitled');
  });
});

describe('adding text that was pasted', () => {
  it('becomes a document that opens as text, with a title from its first words', async () => {
    const got = await importText(`Thoughts on the quarter\n\n${sentences(3, 'sales')}\n\n${sentences(3, 'costs')}`);
    expect(got.kind).toBe('added');
    expect(got.meta).toMatchObject({ title: 'Thoughts on the quarter', fileName: 'Thoughts on the quarter.txt', source: 'text', view: 'text', pageCount: 1, ocrPages: 0, progress: 0, lastOpenedAt: null });
    expect(got.meta.url).toBeUndefined();
    expect(got.meta.charCount).toBeGreaterThan(200);
    expect(await paragraphs(got.meta.id)).toEqual(['Thoughts on the quarter', sentences(3, 'sales'), sentences(3, 'costs')]);
    const stored = (await getFile(got.meta.id))!.blob;
    expect(stored.type).toBe('text/plain;charset=utf-8');
    expect(await stored.text()).toContain(sentences(3, 'costs'));
  });

  it('takes the title that was typed, and follows the setting for bionic reading', async () => {
    updateSettings({ bionicDefault: false });
    const plain = await importText(sentences(2, 'one thing'), '  Memo to the board  ');
    expect(plain.meta).toMatchObject({ title: 'Memo to the board', bionic: false });
    updateSettings({ bionicDefault: true });
    expect((await importText(sentences(2, 'another thing'))).meta.bionic).toBe(true);
  });

  it('knows the same text when it is pasted again, however it was wrapped', async () => {
    const first = await importText('Line one of the memo.\n\nLine two of the memo.');
    const again = await importText('Line one of the memo.\r\n\r\n\r\nLine two of the memo.   ');
    expect(again.kind).toBe('duplicate');
    expect(again.meta.id).toBe(first.meta.id);
    expect((await listDocs()).length).toBe(1);
  });

  it('refuses text without any words', async () => {
    await expect(importText('  \n\n \t ')).rejects.toBeInstanceOf(SourceError);
    expect(await listDocs()).toEqual([]);
  });

  it('cuts a long text into pages and remembers its headings', async () => {
    const text = ['# Part one', sentences(30, 'part one'), '# Part two', sentences(30, 'part two'), '# Part three', sentences(30, 'part three')].join('\n\n');
    const got = await importText(text, 'Long read');
    expect(got.meta.pageCount).toBeGreaterThanOrEqual(3);
    const doc = (await getText(got.meta.id))!;
    const all = doc.pages.flatMap((p) => p.paragraphs);
    expect(doc.headings!.map(([p]) => all[p])).toEqual(['Part one', 'Part two', 'Part three']);
    // every part starts a page
    expect(doc.pages.filter((p) => /^Part (one|two|three)$/.test(p.paragraphs[0])).length).toBe(3);
    expect(doc.pages.every((p) => p.w === undefined && p.runs === undefined)).toBe(true);
  });
});

describe('adding files', () => {
  it('reads a Word file: title, headings and chapters', async () => {
    const got = await importFile(file(await docx(REPORT), 'Annual_report.docx'), nothing, nothing);
    expect(got.kind).toBe('added');
    expect(got.meta).toMatchObject({ title: 'Annual report', fileName: 'Annual_report.docx', source: 'docx', view: 'text' });
    expect((await getFile(got.meta.id))!.blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const doc = (await getText(got.meta.id))!;
    const chapters = headingChapters(doc, buildModel(doc));
    expect(chapters.map((c) => [c.title, c.level])).toEqual([['Annual report', 0], ['Cash', 1], ['Risk', 1]]);
    expect(chapters.every((c, i) => i === 0 || c.sentence > chapters[i - 1].sentence)).toBe(true);
  });

  it('knows a Word file or an e-book that arrives without a name or type', async () => {
    const word = await importFile(file(await docx(REPORT), '1000012345'), nothing, nothing);
    expect(word.meta.source).toBe('docx');
    const book = await importFile(file(await epub(), 'download'), nothing, nothing);
    expect(book.meta).toMatchObject({ source: 'epub', title: 'The Long Voyage', pageCount: 2 });
    expect((await getText(book.meta.id))!.headings!.length).toBe(2);
  });

  it('says so when the same file is added twice', async () => {
    const bytes = await docx(REPORT);
    const first = await importFile(file(bytes, 'a.docx'), nothing, nothing);
    const again = await importFile(file(bytes, 'copy of a.docx'), nothing, nothing);
    expect(again).toMatchObject({ kind: 'duplicate', meta: { id: first.meta.id, fileName: 'a.docx' } });
  });

  it('reads a text file under its file name, and Markdown without its signs', async () => {
    const txt = await importFile(file('First line of the notes.\n\nSecond line.', 'meeting_notes.txt', 'text/plain'), nothing, nothing);
    expect(txt.meta).toMatchObject({ title: 'meeting notes', source: 'text', fileName: 'meeting_notes.txt' });
    const md = await importFile(file('# Plan\n\nWe **must** ship [the app](https://example.com).\n\n- one\n- two', 'plan.md'), nothing, nothing);
    expect(md.meta.title).toBe('plan');
    expect(await paragraphs(md.meta.id)).toEqual(['Plan', 'We must ship the app.', '• one', '• two']);
    expect((await getText(md.meta.id))!.headings).toEqual([[0, 0]]);
  });

  it('reads text files that were not saved as UTF-8', async () => {
    const latin = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x66, 0xfc, 0x72, 0x20, 0x61, 0x6c, 0x6c, 0x65, 0x2e]); // "Café für alle." in windows-1252
    const got = await importFile(file(latin, 'old notes.txt'), nothing, nothing);
    expect(await paragraphs(got.meta.id)).toEqual(['Café für alle.']);
  });

  it('takes the article out of a saved web page', async () => {
    const got = await importFile(file(ARTICLE, 'saved page.html', 'text/html'), nothing, nothing);
    expect(got.meta).toMatchObject({ title: 'Rates held steady', source: 'web', fileName: 'Rates held steady.txt' });
    expect(got.meta.url).toBeUndefined();
    const all = await paragraphs(got.meta.id);
    expect(all[0]).toBe('Rates held steady');
    expect(all.join(' ')).not.toMatch(/Subscribe|Markets/);
  });

  it('hands a PDF to the PDF reader, and uses a title that was given', async () => {
    const got = await importFile(file('%PDF-1.7 pretend', 'Board_pack.pdf', 'application/pdf'), nothing, nothing);
    expect(got.kind).toBe('added');
    expect(got.meta).toMatchObject({ title: 'Board pack', pageCount: 1 });
    expect(got.meta.source).toBeUndefined();
    expect(sourceOf(got.meta)).toBe('pdf');
  });

  it('refuses what it cannot read, with the reason', async () => {
    await expect(importFile(file(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]), 'letter.doc'), nothing, nothing)).rejects.toThrow(/save it as Word \(\.docx\) or PDF/);
    await expect(importFile(file('not a packed file', 'broken.docx'), nothing, nothing)).rejects.toBeInstanceOf(SourceError);
    await expect(importFile(file('', 'empty.txt'), nothing, nothing)).rejects.toThrow(/No readable text/);
    await expect(importFile(file(new Uint8Array([1, 2, 3, 4, 5]), 'mystery'), nothing, nothing)).rejects.toThrow(/not a kind of file/);
    expect(await listDocs()).toEqual([]);
  });
});

describe('adding from the web', () => {
  it('keeps the article with the address it came from', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'html', url: 'https://www.dailyledger.example/markets/rates?ref=home', html: ARTICLE });
    const got = await importFromWeb('dailyledger.example/markets/rates', nothing, nothing);
    expect(fetchPage).toHaveBeenCalledWith('dailyledger.example/markets/rates');
    expect(got.meta).toMatchObject({ title: 'Rates held steady', source: 'web', url: 'https://www.dailyledger.example/markets/rates?ref=home', view: 'text' });
    const doc = (await getText(got.meta.id))!;
    const all = doc.pages.flatMap((p) => p.paragraphs);
    expect(doc.headings!.map(([p, level]) => [all[p], level])).toEqual([['Rates held steady', 0], ['What happens next', 1]]);
    // the same page fetched again is the same document
    expect((await importFromWeb('dailyledger.example/markets/rates', nothing, nothing)).kind).toBe('duplicate');
  });

  it('names a page that has no title after its site', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'html', url: 'https://www.example.org/x', html: `<html><body><p>${sentences(5, 'nothing in particular')}</p></body></html>` });
    const got = await importFromWeb('https://www.example.org/x', nothing, nothing);
    expect(got.meta.title).toBe('example.org');
  });

  it('reads a plain text file on the web, named after the file', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'text', url: 'https://example.org/files/the%20charter.txt', text: `The charter\n\n${sentences(3, 'the charter')}` });
    const got = await importFromWeb('https://example.org/files/the%20charter.txt', nothing, nothing);
    expect(got.meta).toMatchObject({ title: 'the charter', source: 'web', url: 'https://example.org/files/the%20charter.txt' });
  });

  it('adds the Word file an address points to as a Word document', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'file', url: 'https://example.org/report.docx', bytes: await docx(REPORT), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'report.docx' });
    const got = await importFromWeb('https://example.org/report.docx', nothing, nothing);
    expect(got.meta).toMatchObject({ source: 'docx', fileName: 'report.docx', title: 'report' });
  });

  it('passes on the reason when a page cannot be fetched or has no text', async () => {
    vi.mocked(fetchPage).mockRejectedValue(new SourceError('That page was not found. Please check the address.'));
    await expect(importFromWeb('https://example.org/gone', nothing, nothing)).rejects.toThrow('That page was not found');
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'html', url: 'https://example.org/app', html: '<html><body><div id="root"></div><script>start()</script></body></html>' });
    await expect(importFromWeb('https://example.org/app', nothing, nothing)).rejects.toThrow(/No article text was found/);
  });
});

describe('reading the text again', () => {
  it('gives the very same pages and headings, so highlights stay where they are', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'html', url: 'https://example.org/a', html: ARTICLE });
    const long = ['# One', sentences(40, 'one'), '## Inside one', sentences(20, 'inside'), '# Two', sentences(40, 'two')].join('\n\n');
    const added = [
      await importFile(file(await docx(REPORT), 'r.docx'), nothing, nothing),
      await importFile(file(await epub(), 'b.epub'), nothing, nothing),
      await importFile(file('# Plan\n\nWe **must** ship.\n\n1. one\n2. two', 'plan.md'), nothing, nothing),
      await importText(long, 'Long'),
      await importFromWeb('https://example.org/a', nothing, nothing),
    ];
    for (const { meta } of added) {
      const before = (await getText(meta.id))!;
      const after = await reextract(meta.id, nothing, nothing);
      const now = (await getText(meta.id))!;
      expect(now.pages, meta.fileName).toEqual(before.pages);
      expect(now.headings, meta.fileName).toEqual(before.headings);
      expect(after).toMatchObject({ id: meta.id, title: meta.title, source: meta.source, pageCount: meta.pageCount, charCount: meta.charCount });
      expect(after.url).toBe(meta.url);
    }
  });

  it('fails for a document that is not there', async () => {
    await expect(reextract('nope', nothing, nothing)).rejects.toThrow('Document not found');
  });
});

describe('a backup with every kind of document', () => {
  it('brings each one back as what it was', async () => {
    vi.mocked(fetchPage).mockResolvedValue({ kind: 'html', url: 'https://example.org/a?x=1', html: ARTICLE });
    const word = (await importFile(file(await docx(REPORT), 'Annual report.docx'), nothing, nothing)).meta;
    const book = (await importFile(file(await epub(), 'voyage.epub'), nothing, nothing)).meta;
    const pasted = (await importText(`# Memo\n\n${sentences(4, 'the memo')}`, 'Memo')).meta;
    const web = (await importFromWeb('https://example.org/a?x=1', nothing, nothing)).meta;
    const pdf = (await importFile(file('%PDF-1.7 pretend', 'pack.pdf'), nothing, nothing)).meta;
    const texts = new Map<string, unknown>();
    for (const m of [word, book, pasted, web, pdf]) texts.set(m.id, await getText(m.id));

    const { blob } = await createBackup();
    const names = (await readZip(blob)).map((e) => e.name).filter((n) => n.startsWith('documents/')).sort();
    expect(names).toEqual(['documents/Annual report.docx', 'documents/Memo.txt', 'documents/Rates held steady.txt', 'documents/The Long Voyage.epub', 'documents/pack.pdf']);

    await wipe();
    const result = await restoreBackup(await openBackup(blob), { settings: false }, nothing);
    expect(result.failed).toEqual([]);
    expect(result.added.length).toBe(5);
    for (const m of [word, book, pasted, web, pdf]) {
      const back = (await getDoc(m.id))!;
      expect(back, m.title).toMatchObject({ title: m.title, fileName: m.fileName, pageCount: m.pageCount, charCount: m.charCount });
      expect(back.source).toBe(m.source);
      expect(back.url).toBe(m.url);
      expect(await getText(m.id), m.title).toEqual(texts.get(m.id));
    }
    expect((await getDoc(web.id))!.url).toBe('https://example.org/a?x=1');
    expect((await getFile(word.id))!.blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect((await getFile(book.id))!.blob.type).toBe('application/epub+zip');
    expect((await getFile(pasted.id))!.blob.type).toBe('text/plain;charset=utf-8');
    expect((await getFile(pdf.id))!.blob.type).toBe('application/pdf');
    // and the restored files still read the same
    for (const m of [word, book, pasted, web]) {
      await reextract(m.id, nothing, nothing);
      expect(await getText(m.id), m.title).toEqual(texts.get(m.id));
    }
  });
});

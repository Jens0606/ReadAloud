import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { BackupError, createBackup, mergeMeta, openBackup, restoreBackup } from '../src/backup';
import { db, deleteDoc, getDoc, getFile, getText, listAnnotations, listDocs, putAnnotation, saveNewDoc, updateDoc } from '../src/db';
import { loadSettings, settings, updateSettings } from '../src/settings';
import type { Annotation, DocMeta, DocText } from '../src/types';
import { buildZip, readZip } from '../src/zip';

async function idOf(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const pdfBytes = (seed: number, size = 5000) => new Uint8Array(size).map((_, i) => (i * 31 + seed * 7) % 256);

async function addDoc(seed: number, over: Partial<DocMeta> = {}): Promise<DocMeta> {
  const bytes = pdfBytes(seed);
  const id = await idOf(bytes);
  const meta: DocMeta = {
    id, title: `Report ${seed}`, fileName: `report${seed}.pdf`, size: bytes.length, pageCount: 2, createdAt: 1000 + seed,
    lastOpenedAt: 5000 + seed, progress: 0.25, position: 7, ocrPages: 0, charCount: 60,
    cover: new Blob([new Uint8Array([1, 2, 3, seed])], { type: 'image/webp' }), ...over,
  };
  const text: DocText = {
    id, geom: 1,
    pages: [
      { page: 1, paragraphs: ['First paragraph — with “quotes”.', 'Second paragraph.'], w: 595, h: 842, runs: new Float32Array([0, 0, 10, 72.5, 100.25, 200, 12, 1, 1, 0, 6, 72.5, 130, 90, 12, 0]) },
      { page: 2, paragraphs: ['Scanned page.'], ocr: true },
    ],
  };
  await saveNewDoc(meta, new Blob([bytes], { type: 'application/pdf' }), text);
  return meta;
}

const mark = (docId: string, id: string, over: Partial<Annotation> = {}): Annotation => ({
  id, docId, kind: 'highlight', ranges: [{ p: 0, s: 0, e: 5 }], color: '#ffe066', comment: '', quote: 'First', page: 1, createdAt: 10, updatedAt: 10, ...over,
});

async function wipe() {
  const d = await db();
  for (const s of ['docs', 'files', 'texts', 'settings', 'audio', 'annotations'] as const) await d.clear(s);
  await loadSettings();
}

beforeEach(wipe);

describe('backup and restore', () => {
  it('brings a whole library back on an empty tablet', async () => {
    const a = await addDoc(1, { folder: 'Work', bookmarks: [{ id: 'b1', page: 2, sentence: 3, name: 'Here', quote: 'Scanned', createdAt: 9 }], view: 'text', bionic: true });
    const b = await addDoc(2, { title: 'Budget: 2026/27?', lastOpenedAt: null, progress: 0, position: 0 });
    await putAnnotation(mark(a.id, 'm1', { comment: 'Check this' }));
    await putAnnotation(mark(a.id, 'm2', { kind: 'ink', ranges: [], quote: '', stroke: { w: 2, pts: [1, 2, 3, 4.5] } }));
    await putAnnotation(mark(b.id, 'm3', { kind: 'note', ranges: [], quote: '', at: { x: 40, y: 50 }, comment: 'A sticky note' }));
    updateSettings({ folders: ['Work', 'Empty one'], rate: 1.4, fixes: [{ from: 'SARB', to: 'sarb' }] as never });

    const { blob, fileName, manifest } = await createBackup();
    expect(fileName).toMatch(/^ReadAloud backup \d{4}-\d\d-\d\d\.zip$/);
    expect(manifest.documents.map((d) => [d.title, d.marks])).toEqual(expect.arrayContaining([['Report 1', 2], ['Budget: 2026/27?', 1]]));
    // The PDFs sit in the ZIP under their titles, readable without ReadAloud.
    const names = (await readZip(blob)).map((e) => e.name);
    expect(names).toContain('documents/Report 1.pdf');
    expect(names).toContain('documents/Budget 2026 27.pdf');
    expect(names).toContain('How to use this backup.txt');

    await wipe();
    expect(await listDocs()).toEqual([]);
    const opened = await openBackup(blob);
    expect(opened.fresh.length).toBe(2);
    expect(opened.known.length).toBe(0);
    const seen: number[] = [];
    const result = await restoreBackup(opened, { settings: true }, (f) => seen.push(f));
    expect(result).toMatchObject({ updated: 0, marks: 3, failed: [], settings: true });
    expect(result.added.sort()).toEqual([a.id, b.id].sort());
    expect(seen[seen.length - 1]).toBe(1);

    const back = (await getDoc(a.id))!;
    expect(back).toMatchObject({ title: 'Report 1', folder: 'Work', progress: 0.25, position: 7, lastOpenedAt: 5001, view: 'text', bionic: true, pageCount: 2 });
    expect(back.bookmarks).toEqual(a.bookmarks);
    expect(back.cover).toBeInstanceOf(Blob);
    expect(back.cover!.type).toBe('image/webp');
    expect(new Uint8Array(await back.cover!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 1]));
    expect((await getDoc(b.id))!.lastOpenedAt).toBeNull();
    const file = (await getFile(a.id))!;
    expect(file.blob.type).toBe('application/pdf');
    expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(pdfBytes(1));
    const text = (await getText(a.id))!;
    expect(text.geom).toBe(1);
    expect(text.pages[0].paragraphs).toEqual(['First paragraph — with “quotes”.', 'Second paragraph.']);
    expect(Array.from(text.pages[0].runs!)).toEqual([0, 0, 10, 72.5, 100.25, 200, 12, 1, 1, 0, 6, 72.5, 130, 90, 12, 0]);
    expect(text.pages[0].w).toBe(595);
    expect(text.pages[1]).toEqual({ page: 2, paragraphs: ['Scanned page.'], ocr: true });
    const marks = (await listAnnotations(a.id)).sort((x, y) => x.id.localeCompare(y.id));
    expect(marks[0]).toEqual(mark(a.id, 'm1', { comment: 'Check this' }));
    expect(marks[1].stroke).toEqual({ w: 2, pts: [1, 2, 3, 4.5] });
    expect((await listAnnotations(b.id))[0]).toMatchObject({ kind: 'note', at: { x: 40, y: 50 }, comment: 'A sticky note' });
    expect(settings().folders).toEqual(['Work', 'Empty one']);
    expect(settings().rate).toBe(1.4);
    expect(settings().fixes).toEqual([{ from: 'SARB', to: 'sarb' }]);
  });

  it('combines with what the tablet already has and removes nothing', async () => {
    const a = await addDoc(1, { lastOpenedAt: 100, position: 5, progress: 0.1, bookmarks: [{ id: 'b1', page: 1, sentence: 0, name: '', quote: 'x', createdAt: 1 }] });
    await putAnnotation(mark(a.id, 'old', { comment: 'as saved', updatedAt: 20 }));
    await putAnnotation(mark(a.id, 'same', { comment: 'in both', updatedAt: 20 }));
    await addDoc(2);
    const { blob } = await createBackup();

    // Afterwards: reading went on, a mark was edited, one was deleted, one added; a document was deleted and another added.
    await updateDoc(a.id, { lastOpenedAt: 900, position: 40, progress: 0.8, folder: 'Mine', bookmarks: [{ id: 'b2', page: 2, sentence: 9, name: 'new', quote: 'y', createdAt: 2 }] });
    await putAnnotation(mark(a.id, 'old', { comment: 'edited later', updatedAt: 99 }));
    await putAnnotation(mark(a.id, 'new', { comment: 'made later', updatedAt: 50 }));
    const two = (await listDocs()).find((d) => d.title === 'Report 2')!;
    await deleteDoc(two.id);
    const c = await addDoc(3);
    updateSettings({ rate: 2 });

    const opened = await openBackup(blob);
    expect(opened.fresh.map((d) => d.title)).toEqual(['Report 2']);
    expect(opened.known.map((d) => d.title)).toEqual(['Report 1']);
    const result = await restoreBackup(opened, { settings: false });
    expect(result).toMatchObject({ added: [two.id], updated: 1, failed: [], settings: false });

    const now = (await getDoc(a.id))!;
    expect(now).toMatchObject({ lastOpenedAt: 900, position: 40, progress: 0.8, folder: 'Mine' });
    expect(now.bookmarks!.map((b) => b.id)).toEqual(['b1', 'b2']);
    const marks = Object.fromEntries((await listAnnotations(a.id)).map((m) => [m.id, m.comment]));
    expect(marks).toEqual({ old: 'edited later', same: 'in both', new: 'made later' });
    expect((await getDoc(c.id))!.title).toBe('Report 3');
    expect((await listDocs()).length).toBe(3);
    expect(settings().rate).toBe(2);
    expect(settings().folders).toEqual(['Mine']);
  });

  it('takes the reading position from the backup when that is the later one', async () => {
    const a = await addDoc(1, { lastOpenedAt: 900, position: 40, progress: 0.8 });
    await putAnnotation(mark(a.id, 'm', { comment: 'newer in the backup', updatedAt: 70 }));
    const { blob } = await createBackup();
    await updateDoc(a.id, { lastOpenedAt: 100, position: 2, progress: 0.05 });
    await putAnnotation(mark(a.id, 'm', { comment: 'older here', updatedAt: 30 }));
    const result = await restoreBackup(await openBackup(blob), { settings: false });
    expect(result).toMatchObject({ added: [], updated: 1, marks: 1 });
    expect(await getDoc(a.id)).toMatchObject({ lastOpenedAt: 900, position: 40, progress: 0.8 });
    expect((await listAnnotations(a.id))[0].comment).toBe('newer in the backup');
    // Restoring the same backup again changes nothing.
    expect(await restoreBackup(await openBackup(blob), { settings: false })).toMatchObject({ added: [], updated: 0, marks: 0 });
  });

  it('brings back what the colours mean, even when the other settings are left as they are', async () => {
    const a = await addDoc(1);
    await putAnnotation(mark(a.id, 'm1'));
    updateSettings({ rate: 1.6, colorMeanings: { '#ffe066': 'Important', '#9be28a': 'Follow up' } });
    const { blob } = await createBackup();

    await wipe();
    updateSettings({ rate: 0.9, colorMeanings: { '#9be28a': 'Agree' } });
    await restoreBackup(await openBackup(blob), { settings: false });
    expect(settings().rate).toBe(0.9);
    // A meaning given on this tablet wins; colours without one get theirs from the backup.
    expect(settings().colorMeanings).toEqual({ '#ffe066': 'Important', '#9be28a': 'Agree' });

    // With the settings switched on, the backup's meanings replace the ones here.
    await wipe();
    updateSettings({ colorMeanings: { '#9be28a': 'Agree' } });
    await restoreBackup(await openBackup(blob), { settings: true });
    expect(settings().colorMeanings).toEqual({ '#ffe066': 'Important', '#9be28a': 'Follow up' });
    expect(settings().rate).toBe(1.6);
  });

  it('explains files that are not (usable) backups', async () => {
    await expect(openBackup(new Blob(['%PDF-1.7 just a document']))).rejects.toThrow(/not a ReadAloud backup/);
    await expect(openBackup(await buildZip([{ name: 'holiday.txt', data: 'hello' }]))).rejects.toThrow(/not a ReadAloud backup/);
    await addDoc(1);
    const { blob } = await createBackup();
    const cut = blob.slice(0, blob.size - 100);
    await expect(openBackup(cut)).rejects.toThrow(/incomplete or damaged/);
    await expect(openBackup(cut)).rejects.toBeInstanceOf(BackupError);
    const newer = await buildZip([{ name: 'ReadAloud backup.json', data: JSON.stringify({ app: 'ReadAloud', format: 99, createdAt: 1, documents: [] }) }]);
    await expect(openBackup(newer)).rejects.toThrow(/newer version/);
  });

  it('skips a document that was damaged in the file and restores the rest', async () => {
    const a = await addDoc(1);
    const b = await addDoc(2);
    const { blob } = await createBackup();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Find the first PDF's content and flip a byte in it.
    const first = (await openBackup(blob)).manifest.documents[0];
    const needle = new TextEncoder().encode(first.file);
    // (its name appears in the list at the front, then at its own entry, then in the index at the end)
    const found: number[] = [];
    outer: for (let i = 0; i < bytes.length - needle.length; i++) {
      for (let k = 0; k < needle.length; k++) if (bytes[i + k] !== needle[k]) continue outer;
      found.push(i);
    }
    expect(found.length).toBe(3);
    const at = found[1];
    bytes[at + needle.length + 100] ^= 0xff;
    await wipe();
    const result = await restoreBackup(await openBackup(new Blob([bytes])), { settings: false });
    expect(result.failed).toEqual([first.title]);
    expect(result.added).toEqual([first.id === a.id ? b.id : a.id]);
    expect((await listDocs()).length).toBe(1);
  });

  it('ignores records that were tampered with', async () => {
    const a = await addDoc(1);
    await putAnnotation(mark(a.id, 'good'));
    const { blob } = await createBackup();
    const entries = await readZip(blob);
    const inputs = await Promise.all(entries.map(async (e) => {
      let data: Uint8Array | string = await e.bytes();
      if (e.name.endsWith('/marks.json')) data = JSON.stringify([...JSON.parse(await e.text()), { id: 'bad', kind: 'ink' }, null, { id: 5 }, { id: 'other', docId: 'someone-else', ranges: [{ p: 0, s: 0, e: 3 }], updatedAt: 1, createdAt: 1 }]);
      if (e.name.endsWith('/doc.json')) data = JSON.stringify({ ...JSON.parse(await e.text()), id: 'not-the-id', progress: 44, position: -3, view: 'sideways', title: 7 });
      if (e.name === 'settings.json') data = JSON.stringify({ rate: 'very fast', fontSize: 1.3, folders: 'none', toolColors: null, unknownThing: true });
      return { name: e.name, data };
    }));
    await wipe();
    const result = await restoreBackup(await openBackup(await buildZip(inputs)), { settings: true });
    expect(result.failed).toEqual([]);
    const doc = (await getDoc(a.id))!;
    expect(doc).toMatchObject({ id: a.id, title: 'Report 1', progress: 1, position: 0 });
    expect(doc.view).toBeUndefined();
    const marks = await listAnnotations(a.id);
    expect(marks.map((m) => m.id).sort()).toEqual(['good', 'other']);
    expect(marks.every((m) => m.docId === a.id)).toBe(true);
    expect(settings().rate).toBe(1);
    expect(settings().fontSize).toBe(1.3);
    expect(settings().folders).toEqual([]);
    expect(settings().toolColors.pen).toMatch(/^#/);
    expect((settings() as unknown as Record<string, unknown>).unknownThing).toBeUndefined();
  });
});

describe('mergeMeta', () => {
  const base: DocMeta = { id: 'x', title: 'T', fileName: 'f', size: 1, pageCount: 1, createdAt: 1, lastOpenedAt: 10, progress: 0.5, position: 5, ocrPages: 0, charCount: 1 };
  it('returns null when the backup adds nothing', () => {
    expect(mergeMeta(base, { ...base })).toBeNull();
    expect(mergeMeta({ ...base, folder: 'A' }, { ...base, folder: 'B', lastOpenedAt: null })).toBeNull();
  });
  it('fills in a folder only when the document has none', () => {
    expect(mergeMeta(base, { ...base, folder: 'B' })).toEqual({ folder: 'B' });
  });
});

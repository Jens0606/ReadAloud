import { describe, expect, it } from 'vitest';
import { continueReading, daysAgo, folderCounts, folderName, formatBytes, inFilter, searchDocs, sortDocs } from '../src/library';
import type { DocMeta } from '../src/types';

const doc = (title: string, over: Partial<DocMeta> = {}): DocMeta => ({
  id: title, title, fileName: title.toLowerCase().replace(/ /g, '_') + '.pdf', size: 1, pageCount: 1, createdAt: 1,
  lastOpenedAt: null, progress: 0, position: 0, ocrPages: 0, charCount: 1, ...over,
});

const docs = [
  doc('Annual Report 2025', { folder: 'Work', createdAt: 10, lastOpenedAt: 500, progress: 0.4 }),
  doc('Résumé of Zoë', { createdAt: 30, lastOpenedAt: 100, progress: 1 }),
  doc('budget 9', { folder: 'Work', createdAt: 20 }),
  doc('Budget 10', { folder: 'Home', createdAt: 5, lastOpenedAt: 900, progress: 0.05 }),
];
const titles = (list: DocMeta[]) => list.map((d) => d.title);

describe('searching the library', () => {
  it('finds every word, whatever the capitals or accents', () => {
    expect(titles(searchDocs(docs, 'resume zoe'))).toEqual(['Résumé of Zoë']);
    expect(titles(searchDocs(docs, 'REPORT annual'))).toEqual(['Annual Report 2025']);
    expect(titles(searchDocs(docs, 'budget'))).toEqual(['budget 9', 'Budget 10']);
    expect(searchDocs(docs, '   ')).toBe(docs);
    expect(searchDocs(docs, 'nothing like it')).toEqual([]);
  });
  it('also looks at the file name and the folder', () => {
    expect(titles(searchDocs(docs, 'annual_report'))).toEqual(['Annual Report 2025']);
    expect(titles(searchDocs(docs, 'home'))).toEqual(['Budget 10']);
  });
});

describe('ordering the library', () => {
  it('orders by last opened, with never-opened documents by when they were added', () => {
    expect(titles(sortDocs(docs, 'opened'))).toEqual(['Budget 10', 'Annual Report 2025', 'Résumé of Zoë', 'budget 9']);
  });
  it('orders by title the way a person would (9 before 10, capitals ignored)', () => {
    expect(titles(sortDocs(docs, 'title'))).toEqual(['Annual Report 2025', 'budget 9', 'Budget 10', 'Résumé of Zoë']);
  });
  it('orders by date added and by how much is left', () => {
    expect(titles(sortDocs(docs, 'added'))).toEqual(['Résumé of Zoë', 'budget 9', 'Annual Report 2025', 'Budget 10']);
    expect(titles(sortDocs(docs, 'progress'))).toEqual(['budget 9', 'Budget 10', 'Annual Report 2025', 'Résumé of Zoë']);
    expect(titles(docs)[0]).toBe('Annual Report 2025'); // the list given is left alone
  });
});

describe('continue reading', () => {
  it('lists started, unfinished documents, the latest first', () => {
    expect(titles(continueReading(docs))).toEqual(['Budget 10', 'Annual Report 2025']);
    expect(titles(continueReading(docs, 1))).toEqual(['Budget 10']);
  });
});

describe('folders', () => {
  it('filters by folder', () => {
    expect(titles(docs.filter((d) => inFilter(d, { kind: 'folder', name: 'Work' })))).toEqual(['Annual Report 2025', 'budget 9']);
    expect(titles(docs.filter((d) => inFilter(d, { kind: 'none' })))).toEqual(['Résumé of Zoë']);
    expect(docs.filter((d) => inFilter(d, { kind: 'all' })).length).toBe(4);
  });
  it('counts documents per folder, keeping the order and empty folders', () => {
    expect(folderCounts(docs, ['Home', 'Empty', 'Work'])).toEqual([{ name: 'Home', count: 1 }, { name: 'Empty', count: 0 }, { name: 'Work', count: 2 }]);
    // A folder only a document knows about is still shown.
    expect(folderCounts(docs, ['Work'])).toEqual([{ name: 'Work', count: 2 }, { name: 'Home', count: 1 }]);
  });
  it('tidies a new name and refuses doubles', () => {
    expect(folderName('  Board   papers ', ['Work'])).toEqual({ name: 'Board papers' });
    expect(folderName('   ', [])).toHaveProperty('problem');
    expect(folderName('work', ['Work'])).toHaveProperty('problem');
    expect(folderName('work', ['Work'], 'Work')).toEqual({ name: 'work' }); // renaming a folder to itself in other capitals
  });
});

describe('sizes and dates', () => {
  it('writes sizes the way people read them', () => {
    expect(formatBytes(0)).toBe('0 MB');
    expect(formatBytes(45_000)).toBe('45 KB');
    expect(formatBytes(3_240_000)).toBe('3.2 MB');
    expect(formatBytes(84_400_000)).toBe('84 MB');
    expect(formatBytes(1_260_000_000)).toBe('1.3 GB');
  });
  it('says how long ago in days', () => {
    const now = new Date(2026, 11, 4, 9, 0).getTime();
    expect(daysAgo(new Date(2026, 11, 4, 0, 30).getTime(), now)).toBe('today');
    expect(daysAgo(new Date(2026, 11, 3, 23, 50).getTime(), now)).toBe('yesterday');
    expect(daysAgo(new Date(2026, 10, 27, 12, 0).getTime(), now)).toBe('7 days ago');
    expect(daysAgo(new Date(2026, 5, 1).getTime(), now)).toMatch(/^on .*2026/);
  });
});

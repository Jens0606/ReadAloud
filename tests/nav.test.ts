import { describe, expect, it } from 'vitest';
import { chapterAt, cleanTitle, detectChapters, detectHeadings, firstSentenceOfPage, mainChapters, outlineChapters, pageOfSentence } from '../src/chapters';
import { Finder, fold } from '../src/search';
import { buildModel } from '../src/textmodel';
import type { DocText, PageText } from '../src/types';

/** A page whose paragraphs are given as [text, type height]. */
function page(no: number, paras: [string, number][], ocr = false): PageText {
  const runs: number[] = [];
  paras.forEach(([text, h], i) => runs.push(i, 0, text.length, 50, 60 + i * 40, 400, h, 0));
  return { page: no, paragraphs: paras.map((p) => p[0]), w: 600, h: 800, runs: Float32Array.from(runs), ocr };
}

const BODY = 'Cash is the lifeblood of every organisation, and managing it well is a daily discipline. Treasurers forecast receipts and payments.';

describe('chapters found from headings', () => {
  const doc: DocText = {
    id: 'd', geom: 1,
    pages: [
      page(1, [['Treasury Handbook', 30], ['Second edition', 12]]),
      page(2, [['Chapter 1', 18], ['Why Cash Matters', 18], [BODY, 12], ['1.1 Forecasting', 14.5], [BODY, 12]]),
      page(3, [[BODY, 12], ['Chapter 2: Risk', 18], [BODY, 12]]),
      page(4, [['References', 12], [BODY, 12]]),
    ],
  };
  const model = buildModel(doc);
  const chapters = detectChapters(doc, model);

  it('finds the headings in reading order with their pages', () => {
    expect(chapters.map((c) => [c.title, c.page])).toEqual([
      ['Treasury Handbook', 1],
      ['Chapter 1: Why Cash Matters', 2],
      ['1.1 Forecasting', 2],
      ['Chapter 2: Risk', 3],
      ['References', 4],
    ]);
  });
  it('puts smaller headings one level down', () => {
    const level = Object.fromEntries(chapters.map((c) => [c.title, c.level]));
    expect(level['Chapter 1: Why Cash Matters']).toBe(0);
    expect(level['Chapter 2: Risk']).toBe(0);
    expect(level['1.1 Forecasting']).toBe(1);
    expect(level['Treasury Handbook']).toBe(0);
  });
  it('points each chapter at its first sentence', () => {
    const c2 = chapters.find((c) => c.title === 'Chapter 2: Risk')!;
    expect(model.sentences[c2.sentence].text).toBe('Chapter 2: Risk');
    expect(pageOfSentence(model, c2.sentence)).toBe(3);
  });
  it('knows which chapter a sentence is in', () => {
    const c1 = chapters.findIndex((c) => c.title.startsWith('Chapter 1'));
    const c2 = chapters.findIndex((c) => c.title.startsWith('Chapter 2'));
    expect(chapterAt(chapters, chapters[c2].sentence + 1)).toBe(c2);
    expect(chapterAt(chapters, chapters[c1].sentence)).toBe(c1);
    expect(chapterAt([], 5)).toBe(-1);
    expect(chapterAt(chapters.slice(1), 0)).toBe(-1);
  });
  it('ignores lines that repeat on many pages, and long body text', () => {
    const d: DocText = {
      id: 'e', geom: 1,
      pages: [1, 2, 3, 4, 5].map((n) => page(n, [['ACME ANNUAL REPORT', 16], [BODY, 12], [`Chapter ${n}`, 12], [BODY, 12]])),
    };
    const found = detectChapters(d, buildModel(d));
    expect(found.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5']);
  });
  it('keeps only the first line of a contents page', () => {
    const d: DocText = {
      id: 'f', geom: 1,
      pages: [
        page(1, [['Contents', 16], ...Array.from({ length: 9 }, (_, i): [string, number] => [`Chapter ${i + 1} ........ ${i * 10 + 3}`, 12])]),
        page(2, [[BODY, 12]]),
      ],
    };
    expect(detectChapters(d, buildModel(d)).map((c) => c.title)).toEqual(['Contents']);
  });
  it('returns nothing for plain text', () => {
    const d: DocText = { id: 'g', geom: 1, pages: [page(1, [[BODY, 12], [BODY, 12]])] };
    expect(detectChapters(d, buildModel(d))).toEqual([]);
  });
  it('does not trust the letter sizes of scanned pages', () => {
    const d: DocText = { id: 'h', geom: 1, pages: [page(1, [['Some big words', 30], [BODY, 12], ['Appendix B', 12]], true)] };
    expect(detectChapters(d, buildModel(d)).map((c) => c.title)).toEqual(['Appendix B']);
  });
});

describe('chapters from the outline stored in a PDF', () => {
  const doc: DocText = {
    id: 'o', geom: 1,
    pages: [
      page(1, [['Cover', 20]]),
      page(2, [[BODY, 12], ['2. Risk and Hedging', 16], [BODY, 12]]),
      page(3, []),
      page(4, [['Appendix', 16], [BODY, 12]]),
    ],
  };
  const model = buildModel(doc);
  const fakePdf = {
    numPages: 4,
    getOutline: async () => [
      { title: ' Cover ', dest: [{ num: 1, gen: 0 }, { name: 'Fit' }], items: [] },
      { title: 'Risk and  Hedging', dest: 'named-risk', items: [{ title: 'Deep one', dest: [1], items: [{ title: 'Deeper', dest: [1], items: [{ title: 'Too deep', dest: [1] }] }] }] },
      { title: 'A picture page', dest: [2] },
      { title: 'Web link', dest: null },
      { title: 'Broken', dest: 'missing' },
      { title: 'Appendix', dest: [{ num: 4, gen: 0 }] },
    ],
    getDestination: async (name: string) => (name === 'named-risk' ? [{ num: 2, gen: 0 }, { name: 'XYZ' }, 0, 500, 0] : null),
    getPageIndex: async (ref: { num: number }) => ref.num - 1,
  };

  it('reads titles, pages and levels', async () => {
    const chapters = await outlineChapters(fakePdf as never, model);
    expect(chapters.map((c) => [c.title, c.level, c.page])).toEqual([
      ['Cover', 0, 1],
      ['Risk and Hedging', 0, 2],
      ['Deep one', 1, 2],
      ['Deeper', 2, 2],
      ['A picture page', 0, 3],
      ['Appendix', 0, 4],
    ]);
  });
  it('starts a chapter at its heading when the heading is found on the page', async () => {
    const chapters = await outlineChapters(fakePdf as never, model);
    const risk = chapters.find((c) => c.title === 'Risk and Hedging')!;
    expect(model.paras[model.sentences[risk.sentence].para].text).toBe('2. Risk and Hedging');
    // A page without text: reading starts with the next text there is.
    const pic = chapters.find((c) => c.title === 'A picture page')!;
    expect(model.sentences[pic.sentence].text).toBe('Appendix');
  });
  it('copes with a PDF that has no outline, or a broken one', async () => {
    expect(await outlineChapters({ ...fakePdf, getOutline: async () => null } as never, model)).toEqual([]);
    expect(await outlineChapters({ ...fakePdf, getOutline: async () => { throw new Error('bad'); } } as never, model)).toEqual([]);
  });
});

describe('helpers', () => {
  it('tidies titles', () => {
    expect(cleanTitle('  Chapter   1 ')).toBe('Chapter 1');
    expect(cleanTitle('Introduction ......... 5')).toBe('Introduction');
    expect(cleanTitle('x'.repeat(200)).length).toBeLessThanOrEqual(110);
  });
  it('finds the first sentence of a page', () => {
    const d: DocText = { id: 'p', pages: [page(1, [['One. Two.', 12]]), page(2, []), page(3, [['Three.', 12]])] };
    const m = buildModel(d);
    expect(firstSentenceOfPage(m, 1)).toBe(0);
    expect(firstSentenceOfPage(m, 2)).toBe(2);
    expect(firstSentenceOfPage(m, 3)).toBe(2);
    expect(firstSentenceOfPage(m, 99)).toBe(2);
  });
});

describe('search', () => {
  const d: DocText = {
    id: 's',
    pages: [
      { page: 1, paragraphs: ['The Résumé of a “treasurer” — cash, Cash and CASH.', 'No match here.'] },
      { page: 2, paragraphs: ['A café’s cash-flow forecast. Cashcash.'] },
    ],
  };
  const model = buildModel(d);
  const finder = new Finder(model);

  it('folds text without changing its length', () => {
    const t = 'Ünïcödé “quotes” – ﬁ İ 😀';
    expect(fold(t).length).toBe(t.length);
    expect(fold('Résumé')).toBe('resume');
    expect(fold('“x”')).toBe('"x"');
  });
  it('ignores capitals, accents and curly quotes', () => {
    expect(finder.find('cash').hits.length).toBe(6);
    expect(finder.find('RESUME').hits).toEqual([{ p: 0, s: 4, e: 10 }]);
    expect(finder.find('"treasurer"').hits.length).toBe(1);
    expect(finder.find("cafe's").hits.length).toBe(1);
    expect(finder.find('  cash-flow   forecast ').hits.length).toBe(1);
  });
  it('finds nothing for nothing', () => {
    expect(finder.find('   ').hits).toEqual([]);
    expect(finder.find('zebra').hits).toEqual([]);
  });
  it('stops at the limit and says so', () => {
    const r = finder.find('cash', 2);
    expect(r.hits.length).toBe(2);
    expect(r.more).toBe(true);
    expect(finder.find('cash', 6).more).toBe(false);
  });
  it('does not count overlapping matches twice', () => {
    expect(finder.find('cashcash').hits.length).toBe(1);
  });
  it('shows the words around a hit', () => {
    const hit = finder.find('forecast').hits[0];
    const s = finder.snippet(hit, 12, 12);
    expect(s.match).toBe('forecast');
    expect(s.pre.endsWith('cash-flow ')).toBe(true);
    expect((s.pre + s.match + s.post).includes('forecast.')).toBe(true);
  });
});

describe('the chapters the chapter buttons step through', () => {
  const c = (title: string, level: number, sentence: number) => ({ title, level, page: 1, sentence });

  it('uses the top level when it has more than one chapter', () => {
    const list = [c('One', 0, 0), c('1.1', 1, 4), c('1.2', 1, 9), c('Two', 0, 20), c('2.1', 1, 22)];
    expect(mainChapters(list).map((x) => x.title)).toEqual(['One', 'Two']);
  });

  it('goes one level down when everything hangs under a single title', () => {
    const list = [c('The Book', 0, 0), c('Part 1', 1, 3), c('Part 2', 1, 30), c('2.1', 2, 33)];
    expect(mainChapters(list).map((x) => x.title)).toEqual(['The Book', 'Part 1', 'Part 2']);
  });

  it('gives back what there is when there is hardly anything', () => {
    expect(mainChapters([])).toEqual([]);
    expect(mainChapters([c('Only', 0, 0)]).length).toBe(1);
  });
});

describe('headings shown in the text view of a PDF', () => {
  const doc: DocText = {
    id: 'h', geom: 1,
    pages: [
      page(1, [['Treasury Handbook', 30], ['Second edition', 12]]),
      page(2, [['Chapter 1', 18], ['Why Cash Matters', 18], [BODY, 12], ['1.1 Forecasting', 14.5], [BODY, 12]]),
      page(3, [[BODY, 12], ['Chapter 2: Risk', 18], [BODY, 12]]),
    ],
  };
  const model = buildModel(doc);
  it('marks every paragraph of a heading, with its level, and nothing else', () => {
    const marked = new Map(detectHeadings(doc, model));
    const texts = [...marked.keys()].map((i) => model.paras[i].text);
    expect(texts).toEqual(['Treasury Handbook', 'Chapter 1', 'Why Cash Matters', '1.1 Forecasting', 'Chapter 2: Risk']);
    expect(marked.get(model.paras.findIndex((p) => p.text === 'Chapter 1'))).toBe(0);
    expect(marked.get(model.paras.findIndex((p) => p.text === '1.1 Forecasting'))).toBeGreaterThan(0);
  });
});

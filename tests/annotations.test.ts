import { describe, expect, it } from 'vitest';
import { annotationAt, expandToWords, normalizeRanges, quoteOf, reanchor, trimRanges } from '../src/annotations';
import { buildSummary, summaryText } from '../src/notes-summary';
import { buildModel } from '../src/textmodel';
import type { Annotation } from '../src/types';

const model = buildModel({ id: 'd', pages: [
  { page: 1, paragraphs: ['Alpha beta gamma. Delta epsilon.', 'Second paragraph text.'] },
  { page: 2, paragraphs: ['Third one on page two.'] },
] });
const ann = (over: Partial<Annotation>): Annotation => ({
  id: 'a', docId: 'd', ranges: [{ p: 0, s: 6, e: 10 }], color: 'yellow', comment: '', quote: 'beta', page: 1, createdAt: 1, updatedAt: 1, ...over,
});

describe('ranges', () => {
  it('merges touching pieces of one paragraph (page view gives one piece per line)', () => {
    expect(normalizeRanges([{ p: 0, s: 6, e: 10 }, { p: 0, s: 0, e: 5 }, { p: 1, s: 0, e: 4 }, { p: 0, s: 11, e: 16 }]))
      .toEqual([{ p: 0, s: 0, e: 16 }, { p: 1, s: 0, e: 4 }]);
  });
  it('trims spaces and builds the quote', () => {
    const r = trimRanges(model, [{ p: 0, s: 5, e: 11 }]);
    expect(r).toEqual([{ p: 0, s: 6, e: 10 }]);
    expect(quoteOf(model, [{ p: 0, s: 18, e: 32 }, { p: 1, s: 0, e: 6 }])).toBe('Delta epsilon. Second');
  });
});

describe('expandToWords', () => {
  it('widens a mid-word stroke to whole words', () => {
    // "Alpha beta gamma." -> stroke from "ph" to "gam"
    expect(expandToWords(model, [{ p: 0, s: 2, e: 14 }])).toEqual([{ p: 0, s: 0, e: 17 }]);
    expect(expandToWords(model, [{ p: 0, s: 6, e: 10 }])).toEqual([{ p: 0, s: 6, e: 10 }]);
  });
});

describe('annotationAt', () => {
  it('finds the newest highlight under a position', () => {
    const a = ann({ id: 'a', updatedAt: 1 });
    const b = ann({ id: 'b', ranges: [{ p: 0, s: 0, e: 16 }], updatedAt: 5 });
    expect(annotationAt([a, b], 0, 7)!.id).toBe('b');
    expect(annotationAt([a, b], 0, 12)!.id).toBe('b');
    expect(annotationAt([a, b], 0, 20)).toBeNull();
    expect(annotationAt([a], 0, 10)).toBeNull(); // end is exclusive
  });
});

describe('reanchor', () => {
  it('leaves matching highlights alone and moves shifted ones', () => {
    const ok = ann({ id: 'ok' });
    const shifted = ann({ id: 'sh', ranges: [{ p: 0, s: 2, e: 9 }], quote: 'epsilon' });
    const elsewhere = ann({ id: 'el', ranges: [{ p: 0, s: 0, e: 5 }], quote: 'page two' });
    const gone = ann({ id: 'x', quote: 'not in the text' });
    const r = reanchor(model, [ok, shifted, elsewhere, gone]);
    expect(r.moved.map((a) => a.id)).toEqual(['sh', 'el']);
    expect(shifted.ranges).toEqual([{ p: 0, s: 24, e: 31 }]);
    expect(elsewhere).toMatchObject({ page: 2, ranges: [{ p: 2, s: 13, e: 21 }] });
    expect(r.lost.map((a) => a.id)).toEqual(['x']);
  });
});

describe('notes as text', () => {
  it('lists highlights by page with comments', () => {
    const md = summaryText(buildSummary('My Doc', [
      ann({ id: '2', page: 2, ranges: [{ p: 2, s: 0, e: 5 }], quote: 'Third', color: 'green', comment: 'check this' }),
      ann({ id: '1' }),
    ]));
    expect(md.startsWith('Notes: My Doc\n')).toBe(true);
    expect(md.indexOf('PAGE 1')).toBeLessThan(md.indexOf('PAGE 2'));
    expect(md.indexOf('PAGE 1')).toBeGreaterThan(0);
    expect(md).toContain('“beta”');
    expect(md).toContain('  Note: check this\n  Green highlight');
  });
});

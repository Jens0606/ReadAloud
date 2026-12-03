import { describe, expect, it } from 'vitest';
import { Geometry, mergeLines } from '../src/geometry';
import { buildModel, sentenceAt, textFingerprint } from '../src/textmodel';
import type { DocText } from '../src/types';

const doc: DocText = {
  id: 'x',
  geom: 1,
  pages: [
    { page: 1, paragraphs: ['Hello big world. Bye now.'], w: 600, h: 800,
      // "Hello" "big" on line 1; "world." "Bye now." on line 2
      runs: Float32Array.from([
        0, 0, 5, 50, 100, 50, 12, 0,
        0, 6, 9, 105, 100, 30, 12, 0,
        0, 10, 16, 50, 114, 60, 12, 0,
        0, 17, 25, 115, 114, 80, 12, 0,
      ]) },
    { page: 2, paragraphs: ['Second page.', 'Another paragraph here.'], w: 600, h: 800,
      runs: Float32Array.from([0, 0, 12, 50, 100, 120, 12, 0, 1, 0, 23, 50, 130, 230, 12, 0]) },
  ],
};
const model = buildModel(doc);
const geo = new Geometry(doc, model);

describe('Geometry', () => {
  it('gives one rectangle per line for a sentence', () => {
    const s = model.sentences[0]; // "Hello big world."
    const g = geo.rects(s.para, s.start, s.end)!;
    expect(g.page).toBe(1);
    expect(g.rects).toEqual([
      { x: 50, top: 100, w: 85, h: 12 },
      { x: 50, top: 114, w: 60, h: 12 },
    ]);
  });
  it('interpolates inside a run for a single word', () => {
    // "now." = chars 21..25 of the run "Bye now." (17..25, x 115, w 80)
    const g = geo.rects(0, 21, 25)!;
    expect(g.rects.length).toBe(1);
    expect(g.rects[0].x).toBeCloseTo(155);
    expect(g.rects[0].w).toBeCloseTo(40);
  });
  it('uses global paragraph numbers across pages', () => {
    expect(model.paras[2]).toMatchObject({ page: 2, local: 1 });
    const g = geo.rects(2, 0, 7)!;
    expect(g.page).toBe(2);
    expect(g.rects[0].top).toBe(130);
    expect(geo.runs(2).map((r) => r.p)).toEqual([1, 2]);
  });
  it('groups annotation ranges by page', () => {
    const m = geo.rangeRects([{ p: 0, s: 0, e: 5 }, { p: 1, s: 0, e: 6 }]);
    expect([...m.keys()]).toEqual([1, 2]);
  });
  it('returns nothing for documents without positions', () => {
    const plain: DocText = { id: 'y', pages: [{ page: 1, paragraphs: ['Text only.'] }] };
    const g2 = new Geometry(plain, buildModel(plain));
    expect(g2.rects(0, 0, 4)!.rects).toEqual([]);
  });
});

describe('text measurer', () => {
  it('uses letter widths when a measurer is installed', async () => {
    const { setTextMeasurer } = await import('../src/geometry');
    // Pretend "W" is three times as wide as other letters.
    setTextMeasurer((t) => [...t].reduce((n, c) => n + (c === 'W' ? 3 : 1), 0));
    const d2: DocText = { id: 'w', geom: 1, pages: [{ page: 1, paragraphs: ['WWii'], w: 100, h: 100, runs: Float32Array.from([0, 0, 4, 0, 0, 80, 10, 0]) }] };
    const g2 = new Geometry(d2, buildModel(d2));
    expect(g2.rects(0, 2, 4)!.rects[0]).toMatchObject({ x: 60, w: 20 });
    setTextMeasurer((t) => t.length);
  });
});

describe('mergeLines', () => {
  it('keeps separate lines apart', () => {
    expect(mergeLines([{ x: 0, top: 0, w: 10, h: 10 }, { x: 0, top: 14, w: 10, h: 10 }]).length).toBe(2);
  });
});

describe('text model helpers', () => {
  it('finds the sentence at an offset', () => {
    expect(sentenceAt(model, 0, 0)).toBe(0);
    expect(sentenceAt(model, 0, 18)).toBe(1);
    expect(sentenceAt(model, 0, 999)).toBe(1);
  });
  it('fingerprint changes with the text', () => {
    const other = buildModel({ id: 'z', pages: [{ page: 1, paragraphs: ['Hello big world. Bye then.'] }] });
    expect(textFingerprint(model)).not.toBe(textFingerprint(other));
    expect(textFingerprint(model)).toBe(textFingerprint(buildModel(doc)));
  });
});

import { describe, expect, it } from 'vitest';
import { groupFigures, isPictureOnly, paragraphTops, type Rect } from '../src/figures';
import { buildModel } from '../src/textmodel';
import type { DocText } from '../src/types';

const page = { w: 600, h: 800 };
const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

describe('which pictures are shown', () => {
  it('keeps a normal picture and drops specks and thin rules', () => {
    const out = groupFigures([r(100, 200, 300, 150), r(50, 50, 3, 3), r(50, 400, 400, 1)], page);
    expect(out).toEqual([r(100, 200, 300, 150)]);
  });
  it('joins a row of icons into one strip, but not pictures far apart', () => {
    const icons = [0, 1, 2, 3, 4].map((k) => r(150 + k * 60, 500, 45, 45));
    const out = groupFigures([...icons, r(100, 100, 300, 120)], page);
    expect(out).toEqual([r(100, 100, 300, 120), r(150, 500, 285, 45)]);
  });
  it('drops a page-sized background behind text, and a picture text is printed over', () => {
    const words = Array.from({ length: 30 }, (_, k) => r(60, 80 + k * 20, 400, 12));
    expect(groupFigures([r(0, 0, 600, 800)], page, words)).toEqual([]);
    const over = Array.from({ length: 6 }, (_, k) => r(110, 210 + k * 20, 280, 14));
    expect(groupFigures([r(100, 200, 300, 150)], page, over)).toEqual([]);
  });
  it('keeps a full-page picture when the page has no text', () => {
    expect(groupFigures([r(0, 0, 600, 800)], page, [])).toEqual([r(0, 0, 600, 800)]);
  });
  it('orders pictures from top to bottom', () => {
    const out = groupFigures([r(100, 600, 200, 100), r(100, 100, 200, 100)], page);
    expect(out.map((x) => x.y)).toEqual([100, 600]);
  });
});

describe('cover and scanned pages', () => {
  it('a scanned page with hardly any words is shown as a picture', () => {
    expect(isPictureOnly({ page: 1, ocr: true, paragraphs: ['Gaining a Competitive Advantage', 'Noe Hollenbeck'] })).toBe(true);
    expect(isPictureOnly({ page: 1, ocr: true, paragraphs: [Array(80).fill('words').join(' ')] })).toBe(false);
    expect(isPictureOnly({ page: 1, paragraphs: ['A real page'] })).toBe(false);
  });
});

describe('where paragraphs sit on their page', () => {
  it('gives the top of each paragraph, counted through the whole document', () => {
    const doc: DocText = {
      id: 'd',
      pages: [
        { page: 1, paragraphs: ['First', 'Second'], w: 600, h: 800, runs: new Float32Array([0, 0, 5, 50, 100, 40, 12, 0, 1, 0, 6, 50, 300, 40, 12, 0]) },
        { page: 2, paragraphs: ['Third'], w: 600, h: 800, runs: new Float32Array([0, 0, 5, 50, 90, 40, 12, 0]) },
      ],
    };
    const tops = paragraphTops(doc, buildModel(doc));
    expect([...tops]).toEqual([[0, 100], [1, 300], [2, 90]]);
  });
});

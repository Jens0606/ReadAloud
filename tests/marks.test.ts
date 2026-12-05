import { describe, expect, it } from 'vitest';
import { compareAnnotations, rangesBetween, simplifyStroke, strokeHit, strokePath, annotationAt } from '../src/annotations';
import { buildSummary, summaryText } from '../src/notes-summary';
import { colorKey, colorLabel, hexOf, HIGHLIGHT_COLORS, hslHex, INK_COLORS, markerHex, rgbOf, shownColor } from '../src/colors';
import { Geometry } from '../src/geometry';
import { buildModel } from '../src/textmodel';
import { isTextMark, kindOf, type Annotation, type DocText } from '../src/types';

const doc: DocText = {
  id: 'x',
  geom: 1,
  pages: [
    { page: 1, paragraphs: ['Hello big world. Bye now.', 'Next paragraph.'], w: 600, h: 800,
      // "Hello" "big" on line 1; "world." "Bye now." on line 2; "Next paragraph." lower down
      runs: Float32Array.from([
        0, 0, 5, 50, 100, 50, 12, 0,
        0, 6, 9, 105, 100, 30, 12, 0,
        0, 10, 16, 50, 114, 60, 12, 0,
        0, 17, 25, 115, 114, 80, 12, 0,
        1, 0, 15, 50, 150, 150, 12, 0,
      ]) },
  ],
};
const model = buildModel(doc);
const geo = new Geometry(doc, model);
const ann = (over: Partial<Annotation>): Annotation => ({
  id: 'a', docId: 'x', ranges: [], color: '#ffe45c', comment: '', quote: '', page: 1, createdAt: 1, updatedAt: 1, ...over,
});

describe('colours', () => {
  it('offers twelve highlighter and twelve ink colours, all different', () => {
    expect(HIGHLIGHT_COLORS.length).toBe(12);
    expect(INK_COLORS.length).toBe(12);
    expect(new Set(HIGHLIGHT_COLORS.map((c) => c.css)).size).toBe(12);
    expect(new Set(INK_COLORS.map((c) => c.css)).size).toBe(12);
  });
  it('understands the colour names stored by older versions', () => {
    expect(hexOf('yellow')).toBe('#ffe45c');
    expect(hexOf('pink')).toBe('#ffa3cf');
    expect(hexOf('#ABCDEF')).toBe('#abcdef');
    expect(hexOf('#abc')).toBe('#aabbcc');
    expect(hexOf('nonsense')).toBe('#ffe45c');
    expect(hexOf(undefined)).toBe('#ffe45c');
    expect(colorKey('yellow')).toBe('ffe45c');
  });
  it('converts to the 0–1 numbers PDFs use', () => {
    expect(rgbOf('#ff0000')).toEqual([1, 0, 0]);
    expect(rgbOf('#000000')).toEqual([0, 0, 0]);
    expect(rgbOf('yellow')[0]).toBe(1);
  });
  it('keeps a highlighter light enough to read through, whatever colour is picked', () => {
    for (const c of HIGHLIGHT_COLORS) expect(markerHex(c.css)).toBe(c.css); // presets are already light
    const navy = markerHex('#1e3a8a');
    const [r, g, b] = rgbOf(navy);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeGreaterThan(0.6);
    expect(b).toBeGreaterThan(r); // still blue
    expect(shownColor('highlight', '#000000')).not.toBe('#000000');
    expect(shownColor('underline', '#000000')).toBe('#000000');
    expect(shownColor(undefined, 'yellow')).toBe('#ffe45c');
  });
  it('names a colour, including one the user mixed', () => {
    expect(colorLabel('#ffe45c')).toBe('Yellow');
    expect(colorLabel('yellow')).toBe('Yellow');
    expect(colorLabel('#d92d21', false)).toBe('Red'); // as ink
    expect(colorLabel('#d92d21')).toBe('Coral'); // as a highlighter it is shown lighter
  });
  it('mixes colours from hue, strength and lightness', () => {
    expect(hslHex(0, 1, 0.5)).toBe('#ff0000');
    expect(hslHex(120, 1, 0.5)).toBe('#00ff00');
    expect(hslHex(240, 1, 0.5)).toBe('#0000ff');
    expect(hslHex(0, 0, 1)).toBe('#ffffff');
    expect(hslHex(200, 0, 0)).toBe('#000000');
  });
});

describe('rangesBetween', () => {
  it('covers the text between two points in either direction', () => {
    expect(rangesBetween(model, { para: 0, offset: 6 }, { para: 0, offset: 16 })).toEqual([{ p: 0, s: 6, e: 16 }]);
    expect(rangesBetween(model, { para: 0, offset: 16 }, { para: 0, offset: 6 })).toEqual([{ p: 0, s: 6, e: 16 }]);
  });
  it('runs on into the next paragraph', () => {
    expect(rangesBetween(model, { para: 0, offset: 17 }, { para: 1, offset: 4 })).toEqual([{ p: 0, s: 17, e: 25 }, { p: 1, s: 0, e: 4 }]);
    expect(rangesBetween(model, { para: 1, offset: 4 }, { para: 0, offset: 17 })).toEqual([{ p: 0, s: 17, e: 25 }, { p: 1, s: 0, e: 4 }]);
  });
  it('is empty when the pen has not moved off its starting letter', () => {
    expect(rangesBetween(model, { para: 0, offset: 7 }, { para: 0, offset: 7 })).toEqual([]);
  });
});

describe('finding the text under the pen', () => {
  it('finds the letter under a point', () => {
    expect(geo.locate(1, 51, 106)).toEqual({ para: 0, offset: 0 });
    // half way along "Hello" (5 letters over 50 units)
    expect(geo.locate(1, 76, 106)!.offset).toBeGreaterThanOrEqual(2);
    expect(geo.locate(1, 76, 106)!.offset).toBeLessThanOrEqual(3);
    expect(geo.locate(1, 99.9, 106)).toEqual({ para: 0, offset: 5 });
    expect(geo.locate(1, 120, 120)).toMatchObject({ para: 0 });
    expect(geo.locate(1, 120, 120)!.offset).toBeGreaterThanOrEqual(17);
    expect(geo.locate(1, 100, 155)!.para).toBe(1);
  });
  it('counts the gap between two words, and just past the ends of a line, as text', () => {
    expect(geo.locate(1, 102, 106)).not.toBeNull(); // between "Hello" and "big"
    expect(geo.locate(1, 40, 106)).toEqual({ para: 0, offset: 0 }); // just left of the line
    expect(geo.locate(1, 140, 106)).toEqual({ para: 0, offset: 9 }); // just right of it
  });
  it('says "not text" for margins and gaps, so the pen can scroll there', () => {
    expect(geo.locate(1, 300, 106)).toBeNull(); // far right of the line
    expect(geo.locate(1, 60, 135)).toBeNull(); // between the paragraphs
    expect(geo.locate(1, 60, 400)).toBeNull(); // empty lower part of the page
    expect(geo.locate(1, 10, 106)).toBeNull(); // left margin
    expect(geo.locate(2, 60, 106)).toBeNull(); // a page without text
  });
  it('picks the right line where two lines almost touch', () => {
    expect(geo.locate(1, 60, 111)!.offset).toBeLessThan(10); // still line one
    expect(geo.locate(1, 60, 116)!.offset).toBeGreaterThanOrEqual(10); // line two
  });
  it('follows a drag that leaves the text by using the nearest text', () => {
    expect(geo.locate(1, 300, 106, true)).toEqual({ para: 0, offset: 9 }); // right of line one: its end
    expect(geo.locate(1, 60, 400, true)!.para).toBe(1); // far below: the last paragraph
    expect(geo.locate(1, 500, 135, true)).not.toBeNull();
    expect(geo.locate(1, 0, 0, true)).toEqual({ para: 0, offset: 0 });
  });
});

describe('pen strokes', () => {
  it('drops points that add nothing to a line but keeps corners', () => {
    const straight = [0, 0, 1, 0.01, 2, 0, 3, -0.01, 4, 0];
    expect(simplifyStroke(straight, 0.25)).toEqual([0, 0, 4, 0]);
    const corner = [0, 0, 5, 0, 10, 0, 10, 5, 10, 10];
    expect(simplifyStroke(corner, 0.25)).toEqual([0, 0, 10, 0, 10, 10]);
    expect(simplifyStroke([3, 4], 0.25)).toEqual([3, 4]);
    expect(simplifyStroke([3, 4, 5, 6], 0.25)).toEqual([3, 4, 5, 6]);
  });
  it('keeps the shape of a curve within the tolerance', () => {
    const pts: number[] = [];
    for (let i = 0; i <= 200; i++) pts.push(i, Math.sin(i / 20) * 30);
    const out = simplifyStroke(pts, 0.25);
    expect(out.length).toBeLessThan(pts.length / 3);
    expect(out.slice(0, 2)).toEqual([0, 0]);
    expect(out[out.length - 2]).toBe(200);
    // every original point is close to the simplified line
    for (let i = 0; i < pts.length; i += 2) expect(strokeHit({ w: 0, pts: out }, pts[i], pts[i + 1], 0.3)).toBe(true);
  });
  it('tells whether the eraser touches a stroke', () => {
    const stroke = { w: 2, pts: [0, 0, 100, 0] };
    expect(strokeHit(stroke, 50, 0, 3)).toBe(true);
    expect(strokeHit(stroke, 50, 3.9, 3)).toBe(true); // within reach plus half the line's width
    expect(strokeHit(stroke, 50, 6, 3)).toBe(false);
    expect(strokeHit(stroke, 110, 0, 3)).toBe(false); // past the end
    expect(strokeHit({ w: 2, pts: [5, 5] }, 6, 6, 3)).toBe(true); // a dot
  });
  it('draws a stroke as an SVG path', () => {
    expect(strokePath([])).toBe('');
    expect(strokePath([1, 2])).toMatch(/^M1 2/);
    expect(strokePath([0, 0, 10, 0])).toBe('M0 0L10 0');
    const d = strokePath([0, 0, 10, 0, 10, 10]);
    expect(d.startsWith('M0 0')).toBe(true);
    expect(d.endsWith('L10 10')).toBe(true);
    expect(d).toContain('Q');
  });
});

describe('kinds of mark', () => {
  const hl = ann({ id: 'h', ranges: [{ p: 0, s: 0, e: 5 }], quote: 'Hello' });
  const ul = ann({ id: 'u', kind: 'underline', color: '#d92d20', ranges: [{ p: 0, s: 6, e: 9 }], quote: 'big', comment: 'check this' });
  const ink = ann({ id: 'i', kind: 'ink', stroke: { w: 2, pts: [10, 300, 50, 320] } });
  const ink2 = ann({ id: 'i2', kind: 'ink', stroke: { w: 2, pts: [10, 500, 50, 520] } });
  const note = ann({ id: 'n', kind: 'note', at: { x: 300, y: 40 }, comment: 'Ask about this' });

  it('treats records made before the tool panel as highlights', () => {
    expect(kindOf(hl)).toBe('highlight');
    expect(isTextMark(hl)).toBe(true);
    expect(isTextMark(ul)).toBe(true);
    expect(isTextMark(ink)).toBe(false);
    expect(isTextMark(note)).toBe(false);
  });
  it('never finds a drawing or sticky note as "the mark on this text"', () => {
    expect(annotationAt([ink, note, hl], 0, 2)!.id).toBe('h');
    expect(annotationAt([ink, note], 0, 2)).toBeNull();
  });
  it('orders marks down the page, text marks first', () => {
    const sorted = [ink2, note, ul, ink, hl].sort(compareAnnotations).map((a) => a.id);
    expect(sorted).toEqual(['h', 'u', 'n', 'i', 'i2']);
  });
  it('writes every kind into the notes file, counting drawings but not listing each stroke', () => {
    const md = summaryText(buildSummary('Doc', [hl, ul, ink, ink2, note]));
    expect(md).toContain("3 marks and 2 pen strokes");
    expect(simplifyStroke(Array.from({ length: 41 }, (_, i) => [Math.cos(i / 40 * 2 * Math.PI) * 60, Math.sin(i / 40 * 2 * Math.PI) * 40]).flat(), 0.25).length).toBeGreaterThan(20);
    expect(md).toContain('“Hello”\n  Yellow highlight');
    expect(md).toContain('“big”\n  Note: check this\n  Red underline');
    expect(md).toContain('Sticky note: Ask about this');
    expect(md.match(/PAGE 1/g)!.length).toBe(1);
  });
});

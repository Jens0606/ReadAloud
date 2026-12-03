import { describe, expect, it } from 'vitest';
import {
  itemsToLines,
  joinLines,
  linesToParagraphs,
  ocrLinesToParagraphs,
  ocrTextToParagraphs,
  removeHeadersFooters,
  type Line,
  type TItem,
} from '../src/textlayout';

const item = (str: string, x: number, y: number, w = str.length * 5, eol = false, size = 10): TItem => ({ str, x, y, w, size, eol });
const line = (text: string, y: number, x = 50, size = 10, right = 500): Line => ({ text, x, y, size, right });

describe('itemsToLines', () => {
  it('joins fragments on the same baseline and adds missing spaces', () => {
    const lines = itemsToLines([item('Hello', 50, 700, 25), item('world', 80, 700, 25, true), item('Next', 50, 686)]);
    expect(lines.map((l) => l.text)).toEqual(['Hello world', 'Next']);
  });
  it('does not insert spaces inside a word split into fragments', () => {
    const lines = itemsToLines([item('Wor', 50, 700, 15), item('ld', 65, 700, 10)]);
    expect(lines[0].text).toBe('World');
  });
  it('expands ligatures', () => {
    expect(itemsToLines([item('ﬁne', 50, 700)])[0].text).toBe('fine');
  });
});

describe('joinLines', () => {
  it('removes end-of-line hyphenation', () => expect(joinLines('exam-', 'ple text')).toBe('example text'));
  it('keeps hyphen before capitals', () => expect(joinLines('South-', 'Africa')).toBe('South- Africa'));
  it('adds a space normally', () => expect(joinLines('one', 'two')).toBe('one two'));
});

describe('linesToParagraphs', () => {
  it('splits on larger vertical gaps', () => {
    const paras = linesToParagraphs([
      line('First paragraph line one', 700), line('continues here.', 686, 50, 10, 300),
      line('Second paragraph starts', 660), line('and ends.', 646, 50, 10, 200),
    ]);
    expect(paras).toEqual(['First paragraph line one continues here.', 'Second paragraph starts and ends.']);
  });
  it('splits on a short last line ending a sentence', () => {
    const paras = linesToParagraphs([
      line('A full width line of text', 700), line('short end.', 686, 50, 10, 200),
      line('New paragraph', 672), line('continues', 658),
    ]);
    expect(paras.length).toBe(2);
  });
  it('keeps table-of-contents entries on separate lines', () => {
    const paras = linesToParagraphs([
      line('Cover', 700, 50, 10, 90), line('Praise for The Leadership Challenge', 686, 50, 10, 300),
      line('Chapter 1: When Leaders Are at Their Best', 672, 50, 10, 330), line('Notes', 658, 50, 10, 90),
      line('Chapter 2: Credibility Is the Foundation of', 644, 50, 10, 340), line('leadership', 630, 50, 10, 110),
    ]);
    expect(paras).toEqual(['Cover', 'Praise for The Leadership Challenge', 'Chapter 1: When Leaders Are at Their Best', 'Notes', 'Chapter 2: Credibility Is the Foundation of leadership']);
  });
  it('does not split prose at ordinary line ends', () => {
    const paras = linesToParagraphs([
      line('the quarter was difficult for many', 700, 50, 10, 470), line('Treasurers who had hedged early did', 686, 50, 10, 480),
      line('better than those who waited.', 672, 50, 10, 300),
    ]);
    expect(paras.length).toBe(1);
  });
  it('treats a different font size as a heading', () => {
    const paras = linesToParagraphs([line('Chapter One', 720, 50, 18, 200), line('Body text', 690), line('more body', 676)]);
    expect(paras[0]).toBe('Chapter One');
  });
});

describe('removeHeadersFooters', () => {
  it('removes repeated headers and page numbers', () => {
    const pages = [1, 2, 3, 4].map((n) => [
      line('Annual Report 2025', 780), line(`Body of page ${n} first`, 700), line(`Body of page ${n} second`, 686), line(String(n), 40),
    ]);
    const out = removeHeadersFooters(pages, [800, 800, 800, 800]);
    expect(out[0].map((l) => l.text)).toEqual(['Body of page 1 first', 'Body of page 1 second']);
  });
  it('keeps unique first lines', () => {
    const pages = [1, 2, 3].map((n) => [line(`Unique heading ${'abc'[n - 1]}`, 780), line('body', 700)]);
    expect(removeHeadersFooters(pages, [800, 800, 800])[0][0].text).toBe('Unique heading a');
  });
  it('never removes body lines in the middle of a short page', () => {
    const pages = [1, 2, 3].map(() => [line('Same body text', 500), line('Another body line', 480)]);
    expect(removeHeadersFooters(pages, [800, 800, 800])[0].length).toBe(2);
  });
});

describe('ocrTextToParagraphs', () => {
  it('joins wrapped lines and splits on blank lines', () => {
    expect(ocrTextToParagraphs('The quick brown\nfox jum-\nped.\n\nSecond para.\n\n12\n')).toEqual([
      'The quick brown fox jumped.',
      'Second para.',
    ]);
  });
});

describe('repeated headings', () => {
  it('keeps large repeated headings like "Chapter 1"', () => {
    const pages = [1, 2, 3].map((n) => [
      line('Running header', 800, 50, 9), line(`Chapter ${n}`, 760, 50, 18, 200), line('body text here', 700), line('more body', 686),
    ]);
    const out = removeHeadersFooters(pages, [842, 842, 842]);
    expect(out[1].map((l) => l.text)).toEqual(['Chapter 2', 'body text here', 'more body']);
  });
});

describe('ocrLinesToParagraphs', () => {
  it('groups OCR lines by vertical spacing', () => {
    const L = (text: string, y: number, x1 = 1100) => ({ text, x0: 120, y0: y, x1, y1: y + 40 });
    expect(ocrLinesToParagraphs([L('First line of text', 150), L('continues here.', 210, 600), L('Second para', 330), L('ends.', 390, 300)]))
      .toEqual(['First line of text continues here.', 'Second para ends.']);
  });
});

import { alignRuns, linesToParagraphsWithRuns, ocrLinesToParagraphsWithRuns } from '../src/textlayout';

describe('runs (text position on the page)', () => {
  it('maps every fragment to its offsets in the paragraph text', () => {
    const lines = itemsToLines([
      item('The ', 50, 700, 20), item('quick', 70, 700, 25), item('brown', 100, 700, 25, true),
      item('fox jumps.', 50, 686, 50),
    ]);
    const [p] = linesToParagraphsWithRuns(lines);
    expect(p.text).toBe('The quick brown fox jumps.');
    expect(p.runs.map((r) => p.text.slice(r.s, r.e))).toEqual(['The', 'quick', 'brown', 'fox jumps.']);
    expect(p.runs[1]).toMatchObject({ x: 70, y: 700, w: 25 });
    // "The " had a trailing space: its run is narrower than the fragment.
    expect(p.runs[0].w).toBeCloseTo(15);
  });
  it('handles words re-joined across a line-end hyphen', () => {
    const lines = itemsToLines([item('An exam-', 50, 700, 40, true), item('ple here.', 50, 686, 45)]);
    const [p] = linesToParagraphsWithRuns(lines);
    expect(p.text).toBe('An example here.');
    expect(p.runs.map((r) => p.text.slice(r.s, r.e))).toEqual(['An exam', 'ple here.']);
  });
  it('keeps repeated words in order', () => {
    const lines = itemsToLines([item('the', 50, 700, 15), item('the', 70, 700, 15), item('the', 90, 700, 15)]);
    const [p] = linesToParagraphsWithRuns(lines);
    expect(p.runs.map((r) => [r.s, r.e])).toEqual([[0, 3], [4, 7], [8, 11]]);
  });
  it('expands ligatures consistently', () => {
    const lines = itemsToLines([item('ﬁne ﬂow', 50, 700, 40)]);
    const [p] = linesToParagraphsWithRuns(lines);
    expect(p.text.slice(p.runs[0].s, p.runs[0].e)).toBe('fine flow');
  });
  it('skips fragments it cannot place instead of guessing', () => {
    const runs = alignRuns('hello world', [{ text: 'hello world', x: 0, y: 0, size: 10, right: 50, parts: [
      { text: 'hello', x: 0, y: 0, w: 20, size: 10 }, { text: 'zzz', x: 20, y: 0, w: 10, size: 10 }, { text: 'world', x: 30, y: 0, w: 20, size: 10 },
    ] }]);
    expect(runs.map((r) => [r.s, r.e])).toEqual([[0, 5], [6, 11]]);
  });
  it('uses word boxes for OCR text', () => {
    const L = (text: string, y: number, words: [string, number, number][]) => ({
      text, x0: 100, y0: y, x1: 900, y1: y + 40, words: words.map(([t, a, b]) => ({ text: t, x0: a, y0: y, x1: b, y1: y + 40 })),
    });
    const [p] = ocrLinesToParagraphsWithRuns([
      L('Hello big', 100, [['Hello', 100, 300], ['big', 320, 420]]),
      L('world.', 150, [['world.', 100, 330]]),
    ]);
    expect(p.text).toBe('Hello big world.');
    expect(p.runs.map((r) => p.text.slice(r.s, r.e))).toEqual(['Hello', 'big', 'world.']);
    expect(p.runs[1]).toMatchObject({ x: 320, w: 100, y: -140, size: 40 });
  });
});

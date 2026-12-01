import { describe, expect, it } from 'vitest';
import { buildModel, MAX_CHUNK, speakable, splitSentences } from '../src/textmodel';

const parts = (t: string) => splitSentences(t).map(([a, b]) => t.slice(a, b));

describe('splitSentences', () => {
  it('splits ordinary sentences', () => {
    expect(parts('Hello there. How are you? Fine!')).toEqual(['Hello there.', 'How are you?', 'Fine!']);
  });
  it('does not split after abbreviations or initials', () => {
    expect(parts('Dr. Smith met J. Kouzes today. Then left.')).toEqual(['Dr. Smith met J. Kouzes today.', 'Then left.']);
  });
  it('keeps offsets pointing into the original text', () => {
    const t = '  First one.   Second one.  ';
    for (const [a, b] of splitSentences(t)) expect(t.slice(a, b)).toBe(t.slice(a, b).trim());
  });
  it('splits very long sentences into chunks at commas', () => {
    const t = Array.from({ length: 30 }, (_, i) => `clause number ${i}`).join(', ') + '.';
    const ps = parts(t);
    expect(ps.length).toBeGreaterThan(1);
    for (const p of ps) expect(p.length).toBeLessThanOrEqual(MAX_CHUNK);
    expect(ps.join(' ')).toBe(t);
  });
});

describe('buildModel', () => {
  it('numbers sentences across pages and paragraphs', () => {
    const m = buildModel({ id: 'x', pages: [{ page: 1, paragraphs: ['A one. A two.', 'B one.'] }, { page: 2, paragraphs: ['C one.'] }] });
    expect(m.sentences.map((s) => s.text)).toEqual(['A one.', 'A two.', 'B one.', 'C one.']);
    expect(m.paras[1]).toMatchObject({ page: 1, firstSentence: 2, sentenceCount: 1 });
    expect(m.sentences[3]).toMatchObject({ para: 2 });
    expect(m.totalChars).toBe(6 + 6 + 6 + 6);
  });
});

describe('speakable', () => {
  it('drops dot leaders', () => expect(speakable('Chapter 1 ........ 12')).toBe('Chapter 1'));
});

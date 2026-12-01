import { describe, expect, it } from 'vitest';
import { wordTimings } from '../src/tts/wordtiming';

describe('wordTimings', () => {
  it('covers each word in order across the duration', () => {
    const w = wordTimings('Hello there, world.', 0, 2, [4, 3, 4]);
    expect(w.map((x) => 'Hello there, world.'.slice(x.start, x.end))).toEqual(['Hello', 'there', 'world']);
    for (let i = 1; i < w.length; i++) expect(w[i].t0).toBeCloseTo(w[i - 1].t1);
    expect(w[w.length - 1].t1).toBeLessThanOrEqual(2);
    expect(w[0].t0).toBeGreaterThan(0);
  });
  it('gives longer words more time when phoneme counts are available', () => {
    const w = wordTimings('a inflationary', 0, 2, [1, 12]);
    expect(w[1].t1 - w[1].t0).toBeGreaterThan((w[0].t1 - w[0].t0) * 4);
  });
  it('falls back to characters and applies offsets', () => {
    const w = wordTimings('One two', 10, 1, [1]);
    expect(w.map((x) => x.start)).toEqual([10, 14]);
  });
  it('skips punctuation-only tokens', () => {
    expect(wordTimings('Yes — no', 0, 1, [2, 2]).length).toBe(2);
  });
});

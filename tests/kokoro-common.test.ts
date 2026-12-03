import { describe, expect, it } from 'vitest';
import { kokoroStyle, kokoroTokenize, kokoroWordTimes } from '../src/tts/kokoro-common';

describe('kokoro common', () => {
  it('pads ids and picks the style row by length', () => {
    const ids = kokoroTokenize('hə');
    expect(ids[0]).toBe(0);
    expect(ids.at(-1)).toBe(0);
    const voice = new Float32Array(510 * 256).map((_, i) => Math.floor(i / 256));
    expect(kokoroStyle(voice, ids.length)[0]).toBe(ids.length - 2);
  });
  it('turns durations into word times', () => {
    const r = kokoroWordTimes('ab cd.', [40, 10, 10, 20, 10, 10, 10, 40]);
    expect(r.words).toEqual([2, 2]);
    expect(r.wordTimes![0][0]).toBeCloseTo(1);
    expect(r.wordTimes![1][0]).toBeGreaterThan(r.wordTimes![0][1] - 1e-9);
  });
});

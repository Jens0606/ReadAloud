import { describe, expect, it } from 'vitest';
import { PAPERS, bionicLength, bionicPieces, customPaper, inkOnDark, luminance, paperFor } from '../src/look';

/** Contrast between two colours as WCAG measures it (1 = none, 21 = black on white). */
function contrast(a: string, b: string): number {
  const lin = (hex: string) => {
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const [hi, lo] = [lin(a), lin(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('backgrounds', () => {
  it('offers the papers the reader asked for', () => {
    expect(PAPERS.map((p) => p.id)).toEqual(['white', 'paper', 'cream', 'sepia', 'green', 'grey', 'dark', 'black']);
    expect(PAPERS.find((p) => p.id === 'paper')?.grain).toBe(true);
  });

  it('keeps the text easy to read on every paper', () => {
    for (const p of PAPERS) {
      expect(contrast(p.bg, p.text), p.id).toBeGreaterThanOrEqual(7);
      expect(contrast(p.accent, p.accentText), p.id).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.bg, p.accent), p.id).toBeGreaterThanOrEqual(4.5);
      expect(p.dark).toBe(luminance(p.bg) < 0.4);
    }
  });

  it('picks light text for a dark colour of the reader and dark text for a light one', () => {
    const night = customPaper('#102030');
    expect(night.dark).toBe(true);
    expect(contrast(night.bg, night.text)).toBeGreaterThan(7);
    const day = customPaper('#F3E9D2');
    expect(day.dark).toBe(false);
    expect(day.bg).toBe('#f3e9d2');
    expect(contrast(day.bg, day.text)).toBeGreaterThan(7);
  });

  it('reads the stored setting', () => {
    expect(paperFor('auto')).toBeNull();
    expect(paperFor(undefined)).toBeNull();
    expect(paperFor('sepia')?.label).toBe('Sepia');
    expect(paperFor('#000000')?.id).toBe('custom');
    expect(paperFor('no-such-paper')).toBeNull();
  });

  it('lightens dark ink for dark backgrounds and leaves light ink alone', () => {
    expect(inkOnDark('#ffe45c')).toBe('#ffe45c');
    expect(contrast(inkOnDark('#1d1d1f'), '#1e1e21')).toBeGreaterThan(4.5);
    expect(contrast(inkOnDark('#1e3a8a'), '#000000')).toBeGreaterThan(4.5);
  });
});

describe('bionic reading', () => {
  it('makes the start of each word bold, by word length', () => {
    expect([1, 2, 3, 4, 5, 6, 8, 12].map(bionicLength)).toEqual([1, 1, 1, 2, 3, 3, 4, 6]);
    expect(bionicPieces('The quick brown fox')).toEqual([
      ['T', true], ['he', false], [' ', false], ['qui', true], ['ck', false], [' ', false], ['bro', true], ['wn', false], [' ', false], ['f', true], ['ox', false],
    ]);
  });

  it('never changes the text itself', () => {
    const samples = [
      'Hedging — the “natural” way: don’t over-think it (see p. 12).',
      'Rates rose 3.5% in 2024; EUR/USD fell to 1.08.',
      'naïve café Ångström über straße',
      '  leading and trailing spaces  ',
      '',
      '1234 5678',
      'A',
      'e.g. U.S.A. co-operate re-enter',
    ];
    for (const s of samples) expect(bionicPieces(s).map(([t]) => t).join('')).toBe(s);
  });

  it('leaves numbers and punctuation alone', () => {
    const bold = (s: string) => bionicPieces(s).filter(([, b]) => b).map(([t]) => t);
    expect(bold('In 2024, 3.5% of 1,000')).toEqual(['I', 'o']);
    expect(bold('“Hello,” she said.')).toEqual(['Hel', 's', 'sa']);
    // A word with an apostrophe or an accent is one word.
    expect(bold('don’t naïve')).toEqual(['don', 'naï']);
  });
});

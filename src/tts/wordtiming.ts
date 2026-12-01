// Estimates when each word is spoken inside a synthesized sentence.
// Piper does not report word timings, so time is shared out in proportion
// to each word's phoneme count (from the phonemizer), plus a little extra
// for pauses at punctuation. Falls back to character counts if the
// phonemizer's word count does not line up with the text.

export interface WordSpan {
  start: number;
  end: number;
  t0: number;
  t1: number;
}

export function wordTimings(
  text: string,
  offset: number,
  duration: number,
  phonemeWords: number[],
  exact?: [number, number][],
): WordSpan[] {
  const words: { start: number; end: number; tok: string }[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (/[\p{L}\p{N}]/u.test(m[0])) words.push({ start: m.index, end: m.index + m[0].length, tok: m[0] });
  }
  if (words.length === 0) return [];
  const span0 = (w: { start: number; tok: string }) => {
    const core = w.tok.replace(/[^\p{L}\p{N}]+$/u, '');
    const lead = w.tok.length - w.tok.replace(/^[^\p{L}\p{N}]+/u, '').length;
    return { start: offset + w.start + lead, end: offset + w.start + Math.max(lead + 1, core.length) };
  };
  // Exact timings reported by the voice model.
  if (exact && exact.length === words.length) {
    return words.map((w, i) => ({ ...span0(w), t0: exact[i][0], t1: i + 1 < exact.length ? exact[i + 1][0] : Math.max(exact[i][1], duration) }));
  }
  const usePhonemes = phonemeWords.length === words.length;
  const weights = words.map((w, i) => {
    let base = usePhonemes ? phonemeWords[i] : w.tok.replace(/[^\p{L}\p{N}]/gu, '').length * 0.9 + 1;
    if (/[,;:—–]$/.test(w.tok)) base += 3;
    else if (/[.!?…]["'”’)]*$/.test(w.tok)) base += 4;
    return Math.max(1, base);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const lead = Math.min(0.15, duration * 0.04);
  const span = Math.max(0.01, duration - lead * 2);
  let t = lead;
  return words.map((w, i) => {
    const t0 = t;
    t += (weights[i] / total) * span;
    // Highlight only the word itself, not trailing punctuation.
    return { ...span0(w), t0, t1: t };
  });
}

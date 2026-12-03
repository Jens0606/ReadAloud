// Turns stored page/paragraph text into a flat list of sentences that the
// narrator speaks one by one. Every sentence knows its paragraph and its
// character offsets inside that paragraph's text, which is the shared
// coordinate system for highlighting, annotations and bionic rendering.

import type { DocText } from './types';

export interface Para {
  /** global paragraph index */
  index: number;
  page: number;
  /** index of the paragraph within its page */
  local: number;
  text: string;
  /** first sentence index in this paragraph */
  firstSentence: number;
  sentenceCount: number;
}

export interface Sentence {
  index: number;
  para: number;
  start: number;
  end: number;
  text: string;
}

export interface TextModel {
  paras: Para[];
  sentences: Sentence[];
  /** prefix sums of sentence lengths, length = sentences.length + 1 */
  charsBefore: number[];
  totalChars: number;
}

/** Chrome can cut off long utterances, so very long sentences are split. */
export const MAX_CHUNK = 240;

const ABBREV = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|approx|No|Vol|Fig|pp|p|cf|Inc|Ltd|Co|Corp|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.$/i;

/** Splits text into [start, end) ranges of sentences. */
export function splitSentences(text: string): [number, number][] {
  const raw: [number, number][] = [];
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter('en', { granularity: 'sentence' });
    for (const s of seg.segment(text)) raw.push([s.index, s.index + s.segment.length]);
  } else {
    const re = /[^.!?…]+(?:[.!?…]+["'”’)\]]*\s*|$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) && m[0].length > 0) raw.push([m.index, m.index + m[0].length]);
  }

  // Re-join splits after common abbreviations ("Dr. Smith") and initials ("J. Smith").
  const merged: [number, number][] = [];
  for (const r of raw) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const prevText = text.slice(prev[0], prev[1]).trimEnd();
      if (ABBREV.test(prevText) || /(?:^|\s)\p{Lu}\.$/u.test(prevText)) {
        prev[1] = r[1];
        continue;
      }
    }
    merged.push([r[0], r[1]]);
  }

  // Trim whitespace and split overly long sentences.
  const out: [number, number][] = [];
  for (let [a, b] of merged) {
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b <= a) continue;
    for (const piece of chunkLong(text, a, b)) out.push(piece);
  }
  return out;
}

function chunkLong(text: string, a: number, b: number): [number, number][] {
  if (b - a <= MAX_CHUNK) return [[a, b]];
  const res: [number, number][] = [];
  let start = a;
  while (b - start > MAX_CHUNK) {
    const window = text.slice(start, start + MAX_CHUNK);
    // Prefer breaking after ; : , — then at a space.
    let cut = -1;
    for (const re of [/[;:]\s/g, /[,–—)]\s/g, /\s/g]) {
      let m: RegExpExecArray | null;
      let last = -1;
      while ((m = re.exec(window))) if (m.index > MAX_CHUNK * 0.4) last = m.index + m[0].length - 1;
      if (last > 0) { cut = last; break; }
    }
    if (cut <= 0) cut = MAX_CHUNK;
    let end = start + cut;
    let next = end;
    while (end > start && /\s/.test(text[end - 1])) end--;
    while (next < b && /\s/.test(text[next])) next++;
    res.push([start, end]);
    start = next;
  }
  if (b > start) res.push([start, b]);
  return res;
}

export function buildModel(doc: DocText): TextModel {
  const paras: Para[] = [];
  const sentences: Sentence[] = [];
  for (const page of doc.pages) {
    page.paragraphs.forEach((text, local) => {
      const p: Para = { index: paras.length, page: page.page, local, text, firstSentence: sentences.length, sentenceCount: 0 };
      for (const [start, end] of splitSentences(text)) {
        sentences.push({ index: sentences.length, para: p.index, start, end, text: text.slice(start, end) });
        p.sentenceCount++;
      }
      paras.push(p);
    });
  }
  const charsBefore = [0];
  for (const s of sentences) charsBefore.push(charsBefore[charsBefore.length - 1] + s.text.length);
  return { paras, sentences, charsBefore, totalChars: charsBefore[charsBefore.length - 1] };
}

/** The sentence of paragraph `para` that contains character `offset` (or the nearest one). */
export function sentenceAt(model: TextModel, para: number, offset: number): number {
  const p = model.paras[para];
  if (!p || p.sentenceCount === 0) return -1;
  let best = p.firstSentence;
  for (let k = 0; k < p.sentenceCount; k++) {
    const s = model.sentences[p.firstSentence + k];
    if (offset >= s.start) best = s.index;
    if (offset < s.end) break;
  }
  return best;
}

/** A short fingerprint of the text; changes when sentences change. */
export function textFingerprint(model: TextModel): string {
  let h = 0x811c9dc5;
  for (const s of model.sentences) {
    for (let i = 0; i < s.text.length; i++) {
      h ^= s.text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x0a;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + '-' + model.sentences.length;
}

/** Text sent to the speech engine: tidies things that sound bad when read. */
export function speakable(s: string): string {
  return s
    .replace(/\s*\.{3,}\s*\d*$/g, '') // table-of-contents dot leaders
    .replace(/[_=*~#]{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

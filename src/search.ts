// Finding words in the document. Capital letters, accents and curly quotes
// do not matter ("resume" finds "Résumé").
import type { TextModel } from './textmodel';
import type { TextRange } from './types';

const SAME: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '‐': '-', '‑': '-', ' ': ' ', ' ': ' ', ' ': ' ',
};

/** Lower case, accents and fancy punctuation removed. The result has the same length as the text. */
export function fold(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text.toLowerCase();
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    let f = SAME[c];
    if (f === undefined) {
      f = c <= '\x7f' ? c.toLowerCase() : c.normalize('NFD').charAt(0).toLowerCase();
      if (f.length !== 1) f = c;
    }
    out += f;
  }
  return out;
}

export interface SearchResult {
  hits: TextRange[];
  /** true when the search stopped at the limit and there are more */
  more: boolean;
}

export class Finder {
  private folded: string[] = [];

  constructor(private model: TextModel) {}

  private text(p: number): string {
    return (this.folded[p] ??= fold(this.model.paras[p].text));
  }

  /** Every place the words appear, in reading order. */
  find(query: string, limit = 2000): SearchResult {
    const q = fold(query.replace(/\s+/g, ' ').trim());
    const hits: TextRange[] = [];
    if (q.length === 0) return { hits, more: false };
    for (let p = 0; p < this.model.paras.length; p++) {
      const t = this.text(p);
      for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + q.length)) {
        if (hits.length >= limit) return { hits, more: true };
        hits.push({ p, s: at, e: at + q.length });
      }
    }
    return { hits, more: false };
  }

  /** The words around a hit, for showing it in a list. */
  snippet(hit: TextRange, before = 32, after = 64): { pre: string; match: string; post: string } {
    const text = this.model.paras[hit.p]?.text ?? '';
    let a = Math.max(0, hit.s - before);
    let b = Math.min(text.length, hit.e + after);
    // Start and stop at whole words where possible.
    if (a > 0) {
      const sp = text.indexOf(' ', a);
      if (sp >= 0 && sp < hit.s) a = sp + 1;
    }
    if (b < text.length) {
      const sp = text.lastIndexOf(' ', b);
      if (sp > hit.e) b = sp;
    }
    return {
      pre: (a > 0 ? '…' : '') + text.slice(a, hit.s),
      match: text.slice(hit.s, hit.e),
      post: text.slice(hit.e, b) + (b < text.length ? '…' : ''),
    };
  }
}

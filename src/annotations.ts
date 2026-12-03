// Pure helpers for highlights and comments (no browser APIs).
import type { TextModel } from './textmodel';
import type { Annotation, HighlightColor, TextRange } from './types';

export const COLORS: { id: HighlightColor; label: string; css: string; rgb: [number, number, number] }[] = [
  { id: 'yellow', label: 'Yellow', css: '#ffe45c', rgb: [1, 0.894, 0.361] },
  { id: 'green', label: 'Green', css: '#9be28a', rgb: [0.608, 0.886, 0.541] },
  { id: 'blue', label: 'Blue', css: '#8cc8ff', rgb: [0.549, 0.784, 1] },
  { id: 'pink', label: 'Pink', css: '#ffa3cf', rgb: [1, 0.639, 0.812] },
  { id: 'orange', label: 'Orange', css: '#ffbe6b', rgb: [1, 0.745, 0.42] },
];

export const colorOf = (id: HighlightColor) => COLORS.find((c) => c.id === id) ?? COLORS[0];

/** Sorts ranges and joins pieces of the same paragraph that touch (allowing the space between lines). */
export function normalizeRanges(ranges: TextRange[]): TextRange[] {
  const sorted = ranges.filter((r) => r.e > r.s).sort((a, b) => a.p - b.p || a.s - b.s);
  const out: TextRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last.p === r.p && r.s <= last.e + 1) last.e = Math.max(last.e, r.e);
    else out.push({ ...r });
  }
  return out;
}

/** Shrinks ranges so they do not start or end on spaces. */
export function trimRanges(model: TextModel, ranges: TextRange[]): TextRange[] {
  const out: TextRange[] = [];
  for (const r of ranges) {
    const text = model.paras[r.p]?.text;
    if (text === undefined) continue;
    let s = Math.max(0, r.s);
    let e = Math.min(text.length, r.e);
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) out.push({ p: r.p, s, e });
  }
  return out;
}

/** Widens ranges to whole words (used for pen strokes, which start and end mid-word). */
export function expandToWords(model: TextModel, ranges: TextRange[]): TextRange[] {
  return ranges.map((r) => {
    const text = model.paras[r.p]?.text ?? '';
    let s = Math.max(0, Math.min(text.length, r.s));
    let e = Math.max(s, Math.min(text.length, r.e));
    while (s > 0 && /\S/.test(text[s - 1]) && /\S/.test(text[s] ?? ' ')) s--;
    while (e < text.length && /\S/.test(text[e]) && /\S/.test(text[e - 1] ?? ' ')) e++;
    return { p: r.p, s, e };
  });
}

export function quoteOf(model: TextModel, ranges: TextRange[]): string {
  return ranges.map((r) => model.paras[r.p]?.text.slice(r.s, r.e) ?? '').join(' ').replace(/\s+/g, ' ').trim();
}

export function compareAnnotations(a: Annotation, b: Annotation): number {
  const ra = a.ranges[0], rb = b.ranges[0];
  if (!ra || !rb) return a.createdAt - b.createdAt;
  return ra.p - rb.p || ra.s - rb.s || a.createdAt - b.createdAt;
}

/** The topmost (most recently changed) annotation covering a text position. */
export function annotationAt(list: Annotation[], para: number, offset: number): Annotation | null {
  let best: Annotation | null = null;
  for (const a of list) {
    if (a.ranges.some((r) => r.p === para && offset >= r.s && offset < r.e)) {
      if (!best || a.updatedAt > best.updatedAt) best = a;
    }
  }
  return best;
}

/**
 * After the text was extracted again, checks that each highlight still sits
 * on its quoted text and, if not, looks for the quote nearby. Returns the
 * annotations that needed moving (already updated) and those not found.
 */
export function reanchor(model: TextModel, list: Annotation[]): { moved: Annotation[]; lost: Annotation[] } {
  const moved: Annotation[] = [];
  const lost: Annotation[] = [];
  for (const a of list) {
    if (quoteOf(model, a.ranges) === a.quote && a.ranges.length > 0) continue;
    const first = a.ranges[0]?.p ?? 0;
    let found = false;
    // Search outwards from the old paragraph for the whole quote in one paragraph.
    for (let d = 0; d < model.paras.length && !found; d++) {
      for (const p of d === 0 ? [first] : [first - d, first + d]) {
        const para = model.paras[p];
        if (!para) continue;
        const at = para.text.indexOf(a.quote);
        if (at >= 0) {
          a.ranges = [{ p, s: at, e: at + a.quote.length }];
          a.page = para.page;
          found = true;
          break;
        }
      }
      if (d > 400) break;
    }
    (found ? moved : lost).push(a);
  }
  return { moved, lost };
}

export function notesMarkdown(title: string, list: Annotation[]): string {
  const lines = [`# Notes: ${title}`, '', `_${list.length} highlight${list.length === 1 ? '' : 's'}, exported from ReadAloud on ${new Date().toISOString().slice(0, 10)}_`, ''];
  let page = -1;
  for (const a of [...list].sort(compareAnnotations)) {
    if (a.page !== page) {
      page = a.page;
      lines.push(`## Page ${page}`, '');
    }
    lines.push(`> ${a.quote}`, '');
    const meta = `*${colorOf(a.color).label} highlight*`;
    lines.push(a.comment.trim() ? `**Note:** ${a.comment.trim().replace(/\n+/g, ' ')} (${meta})` : meta, '');
  }
  return lines.join('\n');
}

export function newId(): string {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

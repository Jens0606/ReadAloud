// Pure helpers for highlights and comments (no browser APIs).
import type { TextModel } from './textmodel';
import { colorLabel } from './colors';
import { isTextMark, kindOf, type Annotation, type InkStroke, type MarkKind, type TextRange } from './types';

export const KIND_LABEL: Record<MarkKind, string> = {
  highlight: 'Highlight', underline: 'Underline', strike: 'Strike-through', ink: 'Drawing', note: 'Sticky note',
};

export interface TextPos {
  para: number;
  offset: number;
}

/** The text between two positions (in either order), one range per paragraph. */
export function rangesBetween(model: TextModel, a: TextPos, b: TextPos): TextRange[] {
  const forward = a.para < b.para || (a.para === b.para && a.offset <= b.offset);
  const [from, to] = forward ? [a, b] : [b, a];
  const out: TextRange[] = [];
  for (let p = from.para; p <= to.para; p++) {
    const len = model.paras[p]?.text.length;
    if (len === undefined) continue;
    const s = p === from.para ? Math.min(len, Math.max(0, from.offset)) : 0;
    const e = p === to.para ? Math.min(len, Math.max(0, to.offset)) : len;
    if (e > s) out.push({ p, s, e });
  }
  return out;
}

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
  if (ra && rb) return ra.p - rb.p || ra.s - rb.s || a.createdAt - b.createdAt;
  // Drawings and sticky notes have no text position: order them by page, then height on the page.
  const ya = a.at?.y ?? a.stroke?.pts[1] ?? 0;
  const yb = b.at?.y ?? b.stroke?.pts[1] ?? 0;
  return a.page - b.page || (ra ? -1 : rb ? 1 : ya - yb) || a.createdAt - b.createdAt;
}

/** The topmost (most recently changed) annotation covering a text position. */
export function annotationAt(list: Annotation[], para: number, offset: number): Annotation | null {
  let best: Annotation | null = null;
  for (const a of list) {
    if (isTextMark(a) && a.ranges.some((r) => r.p === para && offset >= r.s && offset < r.e)) {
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
    if (!isTextMark(a)) continue; // drawings and sticky notes are placed on the page itself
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
  const marks = list.filter((a) => kindOf(a) !== 'ink');
  const drawings = list.length - marks.length;
  const lines = [`# Notes: ${title}`, '', `_${marks.length} mark${marks.length === 1 ? '' : 's'}${drawings ? ` and ${drawings} pen stroke${drawings === 1 ? '' : 's'}` : ''}, exported from ReadAloud on ${new Date().toISOString().slice(0, 10)}_`, ''];
  let page = -1;
  for (const a of [...marks].sort(compareAnnotations)) {
    if (a.page !== page) {
      page = a.page;
      lines.push(`## Page ${page}`, '');
    }
    const note = a.comment.trim().replace(/\n+/g, ' ');
    if (kindOf(a) === 'note') {
      lines.push(`**Sticky note:** ${note || '(empty)'}`, '');
      continue;
    }
    lines.push(`> ${a.quote}`, '');
    const meta = `*${colorLabel(a.color, kindOf(a) === 'highlight')} ${KIND_LABEL[kindOf(a)].toLowerCase()}*`;
    lines.push(note ? `**Note:** ${note} (${meta})` : meta, '');
  }
  return lines.join('\n');
}

// ---------- pen strokes ----------

/** Removes points that add nothing to the shape (Ramer–Douglas–Peucker). */
export function simplifyStroke(pts: number[], tolerance: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    let far = -1;
    let farD = tolerance;
    for (let i = a + 1; i < b; i++) {
      // Distance from the straight line a–b (or from the point, for a loop that ends where it began).
      const d = len < 1e-6
        ? Math.hypot(pts[i * 2] - ax, pts[i * 2 + 1] - ay)
        : Math.abs(dy * (pts[i * 2] - ax) - dx * (pts[i * 2 + 1] - ay)) / len;
      if (d > farD) { farD = d; far = i; }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(pts[i * 2] * 100) / 100, Math.round(pts[i * 2 + 1] * 100) / 100);
  return out;
}

/** True if the point is within `radius` of the stroke. */
export function strokeHit(stroke: InkStroke, x: number, y: number, radius: number): boolean {
  const p = stroke.pts;
  const r = radius + stroke.w / 2;
  if (p.length === 2) return Math.hypot(p[0] - x, p[1] - y) <= r;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= r) return true;
  }
  return false;
}

/** The stroke as an SVG path (smooth curves through the points). */
export function strokePath(pts: number[]): string {
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M${pts[0]} ${pts[1]}l0.01 0`;
  let d = `M${pts[0]} ${pts[1]}`;
  for (let i = 2; i + 3 < pts.length; i += 2) {
    const mx = (pts[i] + pts[i + 2]) / 2, my = (pts[i + 1] + pts[i + 3]) / 2;
    d += `Q${pts[i]} ${pts[i + 1]} ${Math.round(mx * 100) / 100} ${Math.round(my * 100) / 100}`;
  }
  d += `L${pts[pts.length - 2]} ${pts[pts.length - 1]}`;
  return d;
}

export function newId(): string {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

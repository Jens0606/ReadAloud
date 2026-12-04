// Maps text (paragraph + character offsets) to rectangles on the PDF page,
// using the runs stored at extraction time. Page units, origin top-left.
import type { TextModel } from './textmodel';
import { RUN_FIELDS, type DocText, type PageText, type TextRange } from './types';

/**
 * How wide a piece of text is (any unit, only ratios are used). The default
 * counts characters; the browser installs a real font measurer so positions
 * inside a line allow for narrow and wide letters.
 */
let measure: (text: string, font: number) => number = (t) => t.length;
export function setTextMeasurer(fn: (text: string, font: number) => number) {
  measure = fn;
}

export interface PageRect {
  x: number;
  top: number;
  w: number;
  h: number;
}

export interface PageRun extends PageRect {
  /** global paragraph index */
  p: number;
  s: number;
  e: number;
  font: number;
}

export class Geometry {
  private pages = new Map<number, PageText>();
  private firstPara = new Map<number, number>();
  private cache = new Map<number, PageRun[]>();

  constructor(doc: DocText, private model: TextModel) {
    for (const pg of doc.pages) this.pages.set(pg.page, pg);
    for (const p of model.paras) if (!this.firstPara.has(p.page)) this.firstPara.set(p.page, p.index);
  }

  get pageNumbers(): number[] {
    return [...this.pages.keys()];
  }

  page(n: number): PageText | undefined {
    return this.pages.get(n);
  }

  /** All runs of a page, with global paragraph indices, in reading order. */
  runs(pageNo: number): PageRun[] {
    let out = this.cache.get(pageNo);
    if (out) return out;
    out = [];
    const pg = this.pages.get(pageNo);
    const base = this.firstPara.get(pageNo);
    if (pg?.runs && base !== undefined) {
      const r = pg.runs;
      for (let i = 0; i + RUN_FIELDS - 1 < r.length; i += RUN_FIELDS) {
        out.push({ p: base + r[i], s: r[i + 1], e: r[i + 2], x: r[i + 3], top: r[i + 4], w: r[i + 5], h: r[i + 6], font: r[i + 7] });
      }
    }
    if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(pageNo, out);
    return out;
  }

  /** Rectangles covering characters [s, e) of a paragraph, one per line. */
  rects(para: number, s: number, e: number): { page: number; rects: PageRect[] } | null {
    const p = this.model.paras[para];
    if (!p) return null;
    const pieces: PageRect[] = [];
    for (const r of this.runs(p.page)) {
      if (r.p !== para || r.e <= s || r.s >= e) continue;
      let a = 0;
      let b = 1;
      if (s > r.s || e < r.e) {
        // Part of a run: share out its width by the letters' own widths.
        const text = p.text.slice(r.s, r.e);
        const total = measure(text, r.font) || 1;
        a = s > r.s ? measure(text.slice(0, s - r.s), r.font) / total : 0;
        b = e < r.e ? measure(text.slice(0, e - r.s), r.font) / total : 1;
      }
      pieces.push({ x: r.x + r.w * a, top: r.top, w: r.w * (b - a), h: r.h });
    }
    return { page: p.page, rects: mergeLines(pieces) };
  }

  /**
   * The text position at a point on a page (page units).
   * The point must be on a line of text, with a little room around it; with
   * `nearest`, the closest text on the page is used when it is not.
   */
  locate(pageNo: number, x: number, y: number, nearest = false): { para: number; offset: number } | null {
    // The line is chosen by height first, then the piece of it nearest sideways.
    const found: { r: PageRun; v: number; dx: number }[] = [];
    let minV = Infinity;
    for (const r of this.runs(pageNo)) {
      const slack = r.h * 0.2;
      const dx = x < r.x ? r.x - x : x > r.x + r.w ? x - (r.x + r.w) : 0;
      // "On text" also covers the gaps between words and a little past each end of a line.
      if (!nearest && (y < r.top - slack || y > r.top + r.h + slack || dx > r.h * 1.5)) continue;
      const v = Math.abs(y - (r.top + r.h / 2));
      found.push({ r, v, dx });
      if (v < minV) minV = v;
    }
    let best: PageRun | null = null;
    let bestDx = Infinity;
    for (const f of found) {
      if (f.v <= minV + f.r.h * 0.3 && f.dx < bestDx) {
        bestDx = f.dx;
        best = f.r;
      }
    }
    if (!best) return null;
    return { para: best.p, offset: this.offsetInRun(best, x) };
  }

  /** The character boundary of a run nearest to a horizontal position. */
  private offsetInRun(r: PageRun, x: number): number {
    if (x <= r.x) return r.s;
    if (x >= r.x + r.w) return r.e;
    const text = this.model.paras[r.p]?.text.slice(r.s, r.e) ?? '';
    const total = measure(text, r.font) || 1;
    const target = ((x - r.x) / r.w) * total;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measure(text.slice(0, mid), r.font) <= target) lo = mid;
      else hi = mid - 1;
    }
    if (lo < text.length) {
      const before = measure(text.slice(0, lo), r.font);
      const after = measure(text.slice(0, lo + 1), r.font);
      if (target - before > after - target) lo++;
    }
    return r.s + lo;
  }

  /** Rectangles for a set of ranges, grouped by page. */
  rangeRects(ranges: TextRange[]): Map<number, PageRect[]> {
    const out = new Map<number, PageRect[]>();
    for (const r of ranges) {
      const g = this.rects(r.p, r.s, r.e);
      if (!g || g.rects.length === 0) continue;
      out.set(g.page, [...(out.get(g.page) ?? []), ...g.rects]);
    }
    return out;
  }
}

/** Joins pieces that sit on the same line into one rectangle. */
export function mergeLines(pieces: PageRect[]): PageRect[] {
  const out: PageRect[] = [];
  for (const r of pieces) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.top + last.h / 2 - (r.top + r.h / 2)) < Math.max(last.h, r.h) * 0.5 && r.x >= last.x - 1) {
      const right = Math.max(last.x + last.w, r.x + r.w);
      const top = Math.min(last.top, r.top);
      const bottom = Math.max(last.top + last.h, r.top + r.h);
      last.w = right - last.x;
      last.top = top;
      last.h = bottom - top;
    } else out.push({ ...r });
  }
  return out;
}

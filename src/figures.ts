// Pictures for the text view: the photos, icons and drawings of a PDF page are
// shown where they were printed, between the paragraphs. They are cut out of the
// page when they are about to be seen, so nothing extra is stored.
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { RUN_FIELDS, type DocText, type PageText } from './types';
import type { TextModel } from './textmodel';

/** A rectangle on a page in page units from the top-left corner. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Figure extends Rect {
  url: string;
  /** width of the page it came from (page units) */
  pageW: number;
  /** pixel size of the picture */
  pw: number;
  ph: number;
  alt: string;
}

/** Smallest side, and smallest area, of a picture worth showing (page units). */
const MIN_SIDE = 6;
const MIN_AREA = 150;

const area = (r: Rect) => r.w * r.h;

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Boxes of the text lines of a page (from the stored positions). */
export function textBoxes(pg: PageText): Rect[] {
  const out: Rect[] = [];
  const r = pg.runs;
  if (!r) return out;
  for (let i = 0; i + RUN_FIELDS <= r.length; i += RUN_FIELDS) out.push({ x: r[i + 3], y: r[i + 4], w: r[i + 5], h: r[i + 6] });
  return out;
}

/**
 * Picks the pictures worth showing from every image a page paints: drops specks
 * and rules, page-sized backgrounds, and pictures that text is printed over;
 * joins neighbours that belong together (a row of icons becomes one strip).
 */
export function groupFigures(raw: Rect[], page: { w: number; h: number }, text: Rect[] = []): Rect[] {
  const pageArea = page.w * page.h;
  let list = raw
    .map((r) => ({ x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(r.w, page.w - Math.max(0, r.x)), h: Math.min(r.h, page.h - Math.max(0, r.y)) }))
    .filter((r) => r.w >= MIN_SIDE && r.h >= MIN_SIDE && area(r) >= MIN_AREA);
  const words = text.length;
  // a picture the size of the page, behind the text, is a background
  list = list.filter((r) => !(area(r) > pageArea * 0.7 && words >= 12));
  // join pictures that sit side by side or overlap
  let merged = true;
  while (merged) {
    merged = false;
    outer:
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        const hGap = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
        const vGap = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
        const hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const side = vOverlap >= Math.min(a.h, b.h) * 0.4 && hGap < 40;
        const stack = hOverlap >= Math.min(a.w, b.w) * 0.5 && vGap < 6;
        if (overlapArea(a, b) > 0 || side || stack) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          list[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
          list.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  // text printed over a picture means it is decoration behind the words
  list = list.filter((r) => {
    if (text.length === 0) return true;
    let covered = 0;
    for (const t of text) covered += overlapArea(r, t);
    return covered / area(r) < 0.3;
  });
  list = list.filter((r) => r.w >= 16 && r.h >= 16);
  return list.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Every image a page paints, as rectangles in page units (top-left origin). */
export async function imageRects(page: PDFPageProxy, pdfjs: typeof import('pdfjs-dist')): Promise<Rect[]> {
  const OPS = pdfjs.OPS;
  const vp = page.getViewport({ scale: 1 });
  const list = await page.getOperatorList();
  const single = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  let ctm = vp.transform as number[];
  const stack: number[][] = [];
  const out: Rect[] = [];
  const mul = (m1: number[], m2: number[]) => pdfjs.Util.transform(m1, m2);
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const args = list.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args) && Array.isArray(args[0])) ctm = mul(ctm, args[0] as number[]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (single.has(fn)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      out.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
    }
  }
  return out;
}

/** Cuts a rectangle out of a page as a JPEG. */
export async function renderRegion(page: PDFPageProxy, r: Rect, maxWidth = 1200): Promise<{ blob: Blob; pw: number; ph: number } | null> {
  const scale = Math.max(0.3, Math.min(3, maxWidth / r.w, Math.sqrt(2.5e6 / Math.max(1, r.w * r.h))));
  const pw = Math.max(1, Math.ceil(r.w * scale));
  const ph = Math.max(1, Math.ceil(r.h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, pw, ph);
  const viewport = page.getViewport({ scale, offsetX: -r.x * scale, offsetY: -r.y * scale });
  await page.render({ canvasContext: ctx, viewport }).promise;
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
  canvas.width = canvas.height = 0;
  return blob ? { blob, pw, ph } : null;
}

/** Few words and a page-sized picture: a cover or a scanned page, best shown as it is. */
export function isPictureOnly(pg: PageText): boolean {
  if (!pg.ocr) return false;
  const words = pg.paragraphs.join(' ').split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  return words < 40;
}

/** The top of every paragraph (counted through the whole document), where it is known. */
export function paragraphTops(doc: DocText, model: TextModel): Map<number, number> {
  const tops = new Map<number, number>();
  const byPage = new Map<number, PageText>();
  for (const pg of doc.pages) byPage.set(pg.page, pg);
  const index = new Map<string, number>();
  for (const p of model.paras) index.set(`${p.page}:${p.local}`, p.index);
  for (const pg of doc.pages) {
    const r = pg.runs;
    if (!r || pg.ocr) continue;
    const best = new Map<number, number>();
    for (let i = 0; i + RUN_FIELDS <= r.length; i += RUN_FIELDS) {
      const local = r[i];
      best.set(local, Math.min(best.get(local) ?? Infinity, r[i + 4]));
    }
    for (const [local, top] of best) {
      const g = index.get(`${pg.page}:${local}`);
      if (g !== undefined) tops.set(g, top);
    }
  }
  return tops;
}

/** Makes the pictures of the pages of one PDF, once each, when asked. */
export class Figures {
  private done = new Map<number, Promise<Figure[]>>();
  private urls: string[] = [];
  private pdfjs: Promise<typeof import('pdfjs-dist')> | null = null;

  constructor(private getPdf: () => Promise<PDFDocumentProxy | null>, private doc: DocText) {}

  forPage(n: number): Promise<Figure[]> {
    let p = this.done.get(n);
    if (!p) {
      p = this.make(n).catch((e) => {
        console.warn('[figures] page', n, e);
        return [];
      });
      this.done.set(n, p);
    }
    return p;
  }

  private async make(n: number): Promise<Figure[]> {
    const pdf = await this.getPdf();
    const pg = this.doc.pages.find((x) => x.page === n);
    if (!pdf || !pg || !pg.w || !pg.h) return [];
    const page = await pdf.getPage(n);
    try {
      const size = { w: pg.w, h: pg.h };
      let rects: Rect[];
      if (isPictureOnly(pg)) rects = [{ x: 0, y: 0, w: size.w, h: size.h }];
      else {
        const pdfjs = await (this.pdfjs ??= import('pdfjs-dist'));
        rects = groupFigures(await imageRects(page, pdfjs), size, textBoxes(pg)).slice(0, 8);
      }
      const out: Figure[] = [];
      for (const r of rects) {
        const img = await renderRegion(page, r);
        if (!img) continue;
        const url = URL.createObjectURL(img.blob);
        this.urls.push(url);
        out.push({ ...r, url, pageW: size.w, pw: img.pw, ph: img.ph, alt: `Picture on page ${n}` });
      }
      return out;
    } finally {
      page.cleanup();
    }
  }

  destroy() {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
    this.done.clear();
  }
}

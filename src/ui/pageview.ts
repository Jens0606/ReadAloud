// Page view: the PDF's real pages (drawn by pdf.js) with three layers on top:
// highlights (reading position and the user's colours), and an invisible
// text layer built from our own text positions so selection, taps and
// highlights all use the same paragraph offsets as the rest of the app.
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { setTextMeasurer, type Geometry, type PageRect } from '../geometry';
import { sentenceAt, type TextModel } from '../textmodel';
import { strokePath } from '../annotations';
import { firstSentenceOfPage } from '../chapters';
import { colorKey, hexOf, shownColor } from '../colors';
import { kindOf, type Annotation, type DocText, type MarkKind, type TextRange } from '../types';
import { h, icon } from './dom';
import type { DocView, InkPreview, MarkPreview, PagePoint, TextPos } from './view';

/** Largest canvas per page (pixels). Keeps memory in check on tablets. */
const MAX_PIXELS = 5_000_000;
/** How many pages around the visible ones stay drawn. */
const KEEP_AROUND = 2;
const BOX = 1.16;
const FONTS = ['sans-serif', 'serif', 'monospace'];
const SVG = 'http://www.w3.org/2000/svg';

// Real letter widths for placing highlights inside a line of text.
let measureCtx: CanvasRenderingContext2D | null = null;
const widthCache = new Map<string, number>();
setTextMeasurer((text, font) => {
  const key = font + '|' + text;
  let w = widthCache.get(key);
  if (w === undefined) {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) return text.length;
    measureCtx.font = `20px ${FONTS[font] ?? FONTS[0]}`;
    w = measureCtx.measureText(text).width;
    if (widthCache.size > 4000) widthCache.clear();
    widthCache.set(key, w);
  }
  return w;
});

interface PageState {
  no: number;
  w: number;
  h: number;
  el: HTMLElement;
  hl: HTMLElement;
  /** Underlines, strike-throughs, drawings: painted in their own colour (not blended). */
  marks: HTMLElement;
  ink: SVGSVGElement | null;
  canvas: HTMLCanvasElement | null;
  /** whether the page is mostly light (unknown until it has been drawn once) */
  light: boolean | null;
  text: HTMLElement | null;
  scale: number;
  drawnScale: number;
  token: number;
  task: RenderTask | null;
  visible: boolean;
}

/** Whether a drawn page is mostly light (paper with print) rather than dark (a cover, a slide). */
function isLightPage(canvas: HTMLCanvasElement): boolean {
  try {
    const small = document.createElement('canvas');
    small.width = small.height = 24;
    const ctx = small.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(canvas, 0, 0, 24, 24);
    const d = ctx.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    small.width = small.height = 0;
    return sum / (d.length / 4) > 140;
  } catch {
    return true;
  }
}

export class PageView implements DocView {
  readonly kind = 'pages' as const;
  readonly el: HTMLElement;
  private wrap: HTMLElement;
  private zoomCtl: HTMLElement;
  private zoomLabel!: HTMLElement;
  private pages: PageState[] = [];
  private byNo = new Map<number, PageState>();
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private busy = false;
  private destroyed = false;
  private ready = false;
  private laidOutBase = 0;
  private activeS: number | null = null;
  private activeEls: HTMLElement[] = [];
  private wordEl: HTMLElement | null = null;
  private annEls = new Map<string, { stamp: number; els: Element[] }>();
  private previewEls: Element[] = [];
  private inkPreview: SVGPathElement | null = null;
  private findHits: TextRange[] | null = null;
  private findEls: HTMLElement[][] = [];
  private findCur = -1;
  private ribbons = new Map<number, HTMLElement>();
  private measure = document.createElement('canvas').getContext('2d')!;
  private layoutTimer: ReturnType<typeof setTimeout> | null = null;
  private pinch: { d0: number; z0: number; cx: number; cy: number } | null = null;
  private touches = new Map<number, { x: number; y: number }>();

  constructor(
    private pdf: PDFDocumentProxy,
    doc: DocText,
    private model: TextModel,
    private geo: Geometry,
    private zoom: number,
    private onZoom: (z: number) => void,
  ) {
    this.wrap = h('div', { class: 'pv-pages' });
    this.el = h('div', { class: 'pv' }, this.wrap);
    for (const pg of doc.pages) {
      const hl = h('div', { class: 'pv-hl' });
      const marks = h('div', { class: 'pv-marks' });
      const el = h('div', { class: 'pv-page', 'data-page': pg.page, 'aria-label': `Page ${pg.page}` }, hl, marks);
      const ps: PageState = {
        no: pg.page, w: pg.w ?? 612, h: pg.h ?? 792, el, hl, marks, ink: null, canvas: null, text: null,
        scale: 1, drawnScale: 0, token: 0, task: null, visible: false, light: null,
      };
      this.pages.push(ps);
      this.byNo.set(pg.page, ps);
      this.wrap.append(el);
    }

    this.zoomCtl = this.buildZoom();
    this.el.append(this.zoomCtl);

    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const ps = this.byNo.get(Number((e.target as HTMLElement).dataset.page));
        if (ps) ps.visible = e.isIntersecting;
      }
      this.pump();
    }, { rootMargin: '100% 0px 100% 0px' });
    this.ro = new ResizeObserver(() => {
      if (!this.ready) return;
      if (this.layoutTimer) clearTimeout(this.layoutTimer);
      this.layoutTimer = setTimeout(() => {
        if (Math.abs(this.baseWidth() - this.laidOutBase) > 1) this.layout(true);
      }, 120);
    });
    this.bindPinch();
  }

  /** Sizes are known from the stored page sizes, so layout is instant. */
  mounted() {
    this.ready = true;
    this.layout(false);
    for (const ps of this.pages) this.io.observe(ps.el);
    this.ro.observe(this.el);
  }

  // ---------- layout & zoom ----------

  private baseWidth(): number {
    const avail = Math.max(240, this.el.clientWidth - 16);
    return Math.min(avail, 1100);
  }

  private layout(keepPosition: boolean) {
    if (this.destroyed) return;
    const anchor = keepPosition ? this.anchorAt(window.innerHeight * 0.35) : null;
    const base = this.baseWidth();
    this.laidOutBase = base;
    for (const ps of this.pages) {
      ps.scale = (base / ps.w) * this.zoom;
      ps.el.style.setProperty('--s', String(ps.scale));
      ps.el.style.width = `${ps.w * ps.scale}px`;
      ps.el.style.height = `${ps.h * ps.scale}px`;
    }
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    if (anchor) this.restoreAnchor(anchor, window.innerHeight * 0.35);
    this.pump();
  }

  /** Which page (and how far down it) is at a given height on screen. */
  private anchorAt(clientY: number): { ps: PageState; frac: number } | null {
    for (const ps of this.pages) {
      const r = ps.el.getBoundingClientRect();
      if (r.bottom >= clientY) return { ps, frac: Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height))) };
    }
    return null;
  }

  private restoreAnchor(a: { ps: PageState; frac: number }, clientY: number) {
    const r = a.ps.el.getBoundingClientRect();
    window.scrollBy({ top: r.top + r.height * a.frac - clientY, behavior: 'instant' as ScrollBehavior });
  }

  setZoom(z: number) {
    const next = Math.max(0.5, Math.min(4, Math.round(z * 100) / 100));
    if (next === this.zoom) return;
    this.zoom = next;
    this.onZoom(next);
    this.layout(true);
  }

  private buildZoom(): HTMLElement {
    this.zoomLabel = h('button', { class: 'pv-zoom-label', type: 'button', 'aria-label': 'Reset zoom to fit the page width' }, '100%');
    this.zoomLabel.onclick = () => this.setZoom(1);
    const minus = h('button', { type: 'button', 'aria-label': 'Zoom out' }, '−');
    const plus = h('button', { type: 'button', 'aria-label': 'Zoom in' }, '+');
    minus.onclick = () => this.setZoom(this.zoom / 1.2);
    plus.onclick = () => this.setZoom(this.zoom * 1.2);
    return h('div', { class: 'pv-zoom', role: 'group', 'aria-label': 'Zoom' }, minus, this.zoomLabel, plus);
  }

  /** Two-finger pinch zooms the pages. */
  private bindPinch() {
    const dist = () => {
      const [a, b] = [...this.touches.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    this.el.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        const [a, b] = [...this.touches.values()];
        // Two fingers on the very same spot are not a pinch (the distance between them means nothing).
        if (dist() >= 24) this.pinch = { d0: dist(), z0: this.zoom, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }
    });
    this.el.addEventListener('pointermove', (e) => {
      if (!this.touches.has(e.pointerId)) return;
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size === 2) {
        const r = Math.max(0.3, Math.min(4, dist() / Math.max(1, this.pinch.d0)));
        const rect = this.wrap.getBoundingClientRect();
        this.wrap.style.transformOrigin = `${this.pinch.cx - rect.left}px ${this.pinch.cy - rect.top}px`;
        this.wrap.style.transform = `scale(${r})`;
      }
    });
    const end = (e: PointerEvent) => {
      if (!this.touches.delete(e.pointerId)) return;
      if (this.pinch && this.touches.size < 2) {
        const m = /scale\(([\d.]+)\)/.exec(this.wrap.style.transform);
        const r = m ? Number(m[1]) : 1;
        const anchor = this.anchorAt(this.pinch.cy);
        this.wrap.style.transform = '';
        const z0 = this.pinch.z0;
        const cy = this.pinch.cy;
        this.pinch = null;
        if (Math.abs(r - 1) > 0.03) {
          this.zoom = Math.max(0.5, Math.min(4, Math.round(z0 * r * 100) / 100));
          this.onZoom(this.zoom);
          this.layout(false);
          if (anchor) this.restoreAnchor(anchor, cy);
        }
      }
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }

  // ---------- drawing pages ----------

  /** Draws the pages near the screen, nearest first, one at a time. */
  private pump() {
    if (this.busy || this.destroyed || !this.ready) return;
    const mid = window.innerHeight / 2;
    const wanted = this.pages
      .filter((p) => p.visible && Math.abs(p.drawnScale - p.scale) > p.scale * 0.02)
      .map((p) => {
        const r = p.el.getBoundingClientRect();
        return { p, d: Math.abs((r.top + r.bottom) / 2 - mid) };
      })
      .sort((a, b) => a.d - b.d);
    this.releaseFar();
    const next = wanted[0]?.p;
    if (!next) return;
    this.busy = true;
    this.draw(next)
      .catch((e) => {
        if (e?.name !== 'RenderingCancelledException') console.warn('[pages] draw failed', next.no, e);
      })
      .finally(() => {
        this.busy = false;
        if (!this.destroyed) setTimeout(() => this.pump(), 0);
      });
  }

  private async draw(ps: PageState) {
    const token = ++ps.token;
    const scale = ps.scale;
    const page = await this.pdf.getPage(ps.no);
    if (token !== ps.token || this.destroyed) return;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = ps.w * scale * ps.h * scale * dpr * dpr;
    if (px > MAX_PIXELS) dpr *= Math.sqrt(MAX_PIXELS / px);
    const viewport = page.getViewport({ scale: scale * dpr });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ps.task = page.render({ canvasContext: ctx, viewport });
    try {
      await ps.task.promise;
    } finally {
      ps.task = null;
    }
    if (token !== ps.token || this.destroyed) {
      canvas.width = canvas.height = 0;
      return;
    }
    if (ps.canvas) {
      ps.canvas.width = ps.canvas.height = 0;
      ps.canvas.remove();
    }
    ps.canvas = canvas;
    ps.el.prepend(canvas);
    ps.drawnScale = scale;
    ps.el.classList.add('drawn');
    // A dark background turns light pages into light print on dark. Pages
    // that are dark already (a cover, a slide) are left as they are.
    if (ps.light === null) {
      ps.light = isLightPage(canvas);
      ps.el.classList.toggle('light', ps.light);
    }
    if (!ps.text) this.buildText(ps);
    page.cleanup();
  }

  /** Frees pages far from the screen (canvases are the big memory users). */
  private releaseFar() {
    const vis = this.pages.filter((p) => p.visible).map((p) => p.no);
    if (vis.length === 0) return;
    const lo = Math.min(...vis) - KEEP_AROUND;
    const hi = Math.max(...vis) + KEEP_AROUND;
    for (const ps of this.pages) {
      if (ps.no >= lo && ps.no <= hi) continue;
      if (!ps.canvas && !ps.text) continue;
      ps.token++;
      ps.task?.cancel();
      if (ps.canvas) {
        ps.canvas.width = ps.canvas.height = 0;
        ps.canvas.remove();
        ps.canvas = null;
      }
      // Keep the text layer if the user has a selection inside it.
      const sel = window.getSelection();
      if (ps.text && !(sel && !sel.isCollapsed && sel.anchorNode && ps.text.contains(sel.anchorNode))) {
        ps.text.remove();
        ps.text = null;
      }
      ps.drawnScale = 0;
      ps.el.classList.remove('drawn');
    }
  }

  /** Invisible, selectable text placed exactly over the drawn text. */
  private buildText(ps: PageState) {
    const layer = h('div', { class: 'pv-text' });
    const frag = document.createDocumentFragment();
    for (const r of this.geo.runs(ps.no)) {
      const text = this.model.paras[r.p]?.text.slice(r.s, r.e);
      if (!text) continue;
      const fontPx = r.h / BOX;
      const family = FONTS[r.font] ?? FONTS[0];
      this.measure.font = `${fontPx}px ${family}`;
      const natural = this.measure.measureText(text).width || 1;
      const span = document.createElement('span');
      span.textContent = text;
      span.dataset.p = String(r.p);
      span.dataset.o = String(r.s);
      span.style.cssText =
        `left:calc(var(--s)*${r.x.toFixed(2)}px);top:calc(var(--s)*${r.top.toFixed(2)}px);font-family:${family};` +
        `font-size:calc(var(--s)*${fontPx.toFixed(3)}px);height:calc(var(--s)*${r.h.toFixed(2)}px);` +
        `line-height:calc(var(--s)*${r.h.toFixed(2)}px);transform:scaleX(${(r.w / natural).toFixed(4)})`;
      frag.append(span);
    }
    layer.append(frag);
    ps.text = layer;
    ps.el.append(layer);
  }

  // ---------- highlights ----------

  private box(ps: PageState, r: PageRect, cls: string, layer: HTMLElement = ps.hl): HTMLElement {
    const d = document.createElement('div');
    d.className = cls;
    d.style.cssText =
      `left:calc(var(--s)*${r.x.toFixed(2)}px);top:calc(var(--s)*${r.top.toFixed(2)}px);` +
      `width:calc(var(--s)*${r.w.toFixed(2)}px);height:calc(var(--s)*${r.h.toFixed(2)}px)`;
    layer.append(d);
    return d;
  }

  /** One line of a highlight, underline or strike-through. */
  private markBox(ps: PageState, r: PageRect, kind: MarkKind, color: string, extra = ''): HTMLElement {
    let el: HTMLElement;
    if (kind === 'underline' || kind === 'strike') {
      // The text's baseline sits about four fifths of the way down its box.
      const thick = Math.max(0.7, r.h * 0.065);
      const top = r.top + r.h * (kind === 'underline' ? 0.87 : 0.56) - thick / 2;
      el = this.box(ps, { x: r.x, top, w: r.w, h: thick }, `pv-ann k-${kind}${extra}`, ps.marks);
    } else {
      el = this.box(ps, r, `pv-ann k-highlight c-${colorKey(color)}${extra}`);
    }
    el.style.background = shownColor(kind, color);
    return el;
  }

  /** The drawing layer of a page (made when the page gets its first stroke). */
  private inkLayer(ps: PageState): SVGSVGElement {
    if (!ps.ink) {
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('class', 'pv-ink');
      svg.setAttribute('viewBox', `0 0 ${ps.w} ${ps.h}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      ps.marks.append(svg);
      ps.ink = svg;
    }
    return ps.ink;
  }

  private inkPath(ps: PageState, color: string, w: number, pts: number[]): SVGPathElement {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', strokePath(pts));
    path.setAttribute('stroke', hexOf(color));
    path.setAttribute('stroke-width', String(w));
    this.inkLayer(ps).append(path);
    return path;
  }

  setActiveSentence(i: number | null) {
    if (i === this.activeS) return;
    this.activeS = i;
    this.activeEls.forEach((e) => e.remove());
    this.activeEls = [];
    this.clearWord();
    if (i === null) return;
    const s = this.model.sentences[i];
    const g = s && this.geo.rects(s.para, s.start, s.end);
    const ps = g && this.byNo.get(g.page);
    if (!g || !ps) return;
    for (const r of g.rects) {
      this.activeEls.push(this.box(ps, pad(r, 1.5), 'pv-tts-s'));
      // A thin underline in its own layer keeps the reading position
      // visible on dark or coloured page backgrounds too.
      const u = document.createElement('div');
      u.className = 'pv-tts-u';
      u.style.cssText =
        `left:calc(var(--s)*${r.x.toFixed(2)}px);top:calc(var(--s)*${(r.top + r.h).toFixed(2)}px);` +
        `width:calc(var(--s)*${r.w.toFixed(2)}px)`;
      ps.el.append(u);
      this.activeEls.push(u);
    }
  }

  setActiveWord(i: number, start: number, end: number) {
    const s = this.model.sentences[i];
    const g = s && this.geo.rects(s.para, s.start + start, s.start + end);
    const ps = g && this.byNo.get(g.page);
    this.clearWord();
    if (!g || !ps || !g.rects[0]) return;
    this.wordEl = this.box(ps, pad(g.rects[0], 1), 'pv-tts-w');
  }

  clearWord() {
    this.wordEl?.remove();
    this.wordEl = null;
  }

  /** Draws what changed since the last call (marks are matched by id). */
  setAnnotations(list: Annotation[]) {
    const seen = new Set<string>();
    for (const a of list) {
      seen.add(a.id);
      const have = this.annEls.get(a.id);
      if (have && have.stamp === a.updatedAt) continue;
      have?.els.forEach((e) => e.remove());
      this.annEls.set(a.id, { stamp: a.updatedAt, els: this.drawMark(a) });
    }
    for (const [id, v] of this.annEls) {
      if (seen.has(id)) continue;
      v.els.forEach((e) => e.remove());
      this.annEls.delete(id);
    }
  }

  private drawMark(a: Annotation): Element[] {
    const kind = kindOf(a);
    const els: Element[] = [];
    if (kind === 'ink') {
      const ps = this.byNo.get(a.page);
      if (ps && a.stroke) els.push(this.inkPath(ps, a.color, a.stroke.w, a.stroke.pts));
      return els;
    }
    if (kind === 'note') {
      const ps = this.byNo.get(a.page);
      if (!ps || !a.at) return els;
      const b = h('button', {
        class: 'pv-sticky', type: 'button', 'data-mark': a.id,
        'aria-label': `Sticky note: ${a.comment.trim().slice(0, 60) || 'empty'}`, title: a.comment.trim().slice(0, 200),
        style: `left:calc(var(--s)*${a.at.x.toFixed(2)}px);top:calc(var(--s)*${a.at.y.toFixed(2)}px);--c:${hexOf(a.color)}`,
      }, icon('sticky'));
      ps.el.append(b);
      els.push(b);
      return els;
    }
    let last: { ps: PageState; r: PageRect } | null = null;
    for (const [pageNo, rects] of this.geo.rangeRects(a.ranges)) {
      const ps = this.byNo.get(pageNo);
      if (!ps) continue;
      for (const r of rects) {
        const el = this.markBox(ps, r, kind, a.color);
        el.dataset.id = a.id;
        els.push(el);
        last = { ps, r };
      }
    }
    if (last && a.comment.trim()) {
      const r = last.r;
      els.push(this.box(last.ps, { x: r.x + r.w - 1, top: r.top - r.h * 0.35, w: r.h * 0.7, h: r.h * 0.7 }, 'pv-note'));
    }
    return els;
  }

  setPreview(p: MarkPreview | null) {
    this.previewEls.forEach((e) => e.remove());
    this.previewEls = [];
    if (!p) return;
    for (const [pageNo, rects] of this.geo.rangeRects(p.ranges)) {
      const ps = this.byNo.get(pageNo);
      if (!ps) continue;
      for (const r of rects) this.previewEls.push(this.markBox(ps, r, p.kind, p.color, ' preview'));
    }
  }

  setInkPreview(p: InkPreview | null) {
    if (!p) {
      this.inkPreview?.remove();
      this.inkPreview = null;
      return;
    }
    const ps = this.byNo.get(p.page);
    if (!ps) return;
    if (!this.inkPreview) this.inkPreview = this.inkPath(ps, p.color, p.w, p.pts);
    else this.inkPreview.setAttribute('d', strokePath(p.pts));
  }

  // ---------- search and bookmarks ----------

  setSearch(hits: TextRange[], current: number) {
    if (hits !== this.findHits) {
      this.findHits = hits;
      for (const els of this.findEls) for (const e of els) e.remove();
      this.findCur = -1;
      this.findEls = hits.map((hit) => {
        const g = this.geo.rects(hit.p, hit.s, hit.e);
        const ps = g && this.byNo.get(g.page);
        return g && ps ? g.rects.map((r) => this.box(ps, pad(r, 1), 'pv-find')) : [];
      });
    }
    if (current !== this.findCur) {
      for (const e of this.findEls[this.findCur] ?? []) e.classList.remove('cur');
      for (const e of this.findEls[current] ?? []) e.classList.add('cur');
      this.findCur = current;
    }
  }

  sentenceAtY(y: number): number | null {
    const a = this.anchorAt(y);
    if (!a) return this.model.sentences.length ? this.model.sentences.length - 1 : null;
    const yPage = a.frac * a.ps.h;
    // The first piece of text (in reading order) that reaches below that height.
    for (const r of this.geo.runs(a.ps.no)) {
      if (r.top + r.h <= yPage) continue;
      const s = sentenceAt(this.model, r.p, r.s);
      if (s >= 0) return s;
    }
    return this.model.sentences.length ? firstSentenceOfPage(this.model, a.ps.no + 1) : null;
  }

  /** The page at a height on screen. */
  pageAtY(y: number): number | null {
    return this.anchorAt(y)?.ps.no ?? null;
  }

  setBookmarks(pages: number[]) {
    const on = new Set(pages);
    for (const [no, el] of this.ribbons) {
      if (on.has(no)) continue;
      el.remove();
      this.ribbons.delete(no);
    }
    for (const no of on) {
      const ps = this.byNo.get(no);
      if (!ps || this.ribbons.has(no)) continue;
      const el = h('div', { class: 'pv-bookmark', title: 'Bookmarked page' }, icon('bookmark'));
      ps.el.append(el);
      this.ribbons.set(no, el);
    }
  }

  // ---------- points on screen ----------

  pagePoint(x: number, y: number, onPage?: number): PagePoint | null {
    for (const ps of this.pages) {
      if (onPage !== undefined ? ps.no !== onPage : !ps.visible) continue;
      const r = ps.el.getBoundingClientRect();
      const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      if (!inside && onPage === undefined) continue;
      const scale = r.width / ps.w || 1;
      return {
        page: ps.no, scale, w: ps.w, h: ps.h,
        x: Math.max(0, Math.min(ps.w, (x - r.left) / scale)),
        y: Math.max(0, Math.min(ps.h, (y - r.top) / scale)),
      };
    }
    return null;
  }

  locate(x: number, y: number, nearest = false): TextPos | null {
    let pp = this.pagePoint(x, y);
    if (!pp && nearest) {
      // Off the page (between pages, or past an edge): use the nearest page.
      let best: PageState | null = null;
      let bestD = Infinity;
      for (const ps of this.pages) {
        if (!ps.visible) continue;
        const r = ps.el.getBoundingClientRect();
        const d = Math.max(r.top - y, y - r.bottom, 0) + Math.max(r.left - x, x - r.right, 0);
        if (d < bestD) { bestD = d; best = ps; }
      }
      if (best) pp = this.pagePoint(x, y, best.no);
    }
    return pp ? this.geo.locate(pp.page, pp.x, pp.y, nearest) : null;
  }

  // ---------- positions ----------

  private firstRect(i: number): { ps: PageState; r: PageRect | null } | null {
    const s = this.model.sentences[i];
    if (!s) return null;
    return this.rangeRect({ p: s.para, s: s.start, e: s.end });
  }

  private rangeRect(range: TextRange): { ps: PageState; r: PageRect | null } | null {
    const g = this.geo.rects(range.p, range.s, range.e);
    const ps = g && this.byNo.get(g.page);
    if (!g || !ps) return null;
    return { ps, r: g.rects[0] ?? null };
  }

  sentenceRect(i: number): DOMRect | null {
    const f = this.firstRect(i);
    if (!f) return null;
    const pr = f.ps.el.getBoundingClientRect();
    if (!f.r) return new DOMRect(pr.left, pr.top, pr.width, 1);
    return new DOMRect(pr.left + f.r.x * f.ps.scale, pr.top + f.r.top * f.ps.scale, f.r.w * f.ps.scale, f.r.h * f.ps.scale);
  }

  scrollToSentence(i: number, behavior: ScrollBehavior) {
    this.scrollTo(this.firstRect(i), behavior);
  }

  scrollToRange(r: TextRange, behavior: ScrollBehavior) {
    this.scrollTo(this.rangeRect(r), behavior);
  }

  scrollToPage(page: number, y: number | null, behavior: ScrollBehavior) {
    const ps = this.byNo.get(page) ?? this.pages[Math.max(0, Math.min(this.pages.length - 1, page - 1))];
    if (!ps) return;
    this.scrollTo({ ps, r: y === null ? null : { x: 0, top: y, w: 1, h: 1 } }, behavior);
  }

  private scrollTo(f: { ps: PageState; r: PageRect | null } | null, behavior: ScrollBehavior) {
    if (!f) return;
    const pr = f.ps.el.getBoundingClientRect();
    const top = pr.top + (f.r ? f.r.top * f.ps.scale : 0);
    const y = window.scrollY + top - (f.r ? (window.innerHeight - 170) * 0.3 : 84);
    window.scrollTo({ top: Math.max(0, y), behavior });
    // When zoomed in, also bring the text into view sideways.
    if (f.r && this.el.scrollWidth > this.el.clientWidth + 4) {
      const left = f.ps.el.offsetLeft + f.r.x * f.ps.scale;
      if (left < this.el.scrollLeft + 24 || left > this.el.scrollLeft + this.el.clientWidth * 0.7) {
        this.el.scrollTo({ left: Math.max(0, left - 40), behavior });
      }
    }
  }

  destroy() {
    this.destroyed = true;
    this.io.disconnect();
    this.ro.disconnect();
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    for (const ps of this.pages) {
      ps.token++;
      ps.task?.cancel();
      if (ps.canvas) ps.canvas.width = ps.canvas.height = 0;
    }
    this.el.remove();
  }
}

function pad(r: PageRect, by: number): PageRect {
  return { x: r.x - by, top: r.top - by * 0.5, w: r.w + by * 2, h: r.h + by };
}

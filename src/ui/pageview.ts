// Page view: the PDF's real pages (drawn by pdf.js) with three layers on top:
// highlights (reading position and the user's colours), and an invisible
// text layer built from our own text positions so selection, taps and
// highlights all use the same paragraph offsets as the rest of the app.
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { setTextMeasurer, type Geometry, type PageRect } from '../geometry';
import type { TextModel } from '../textmodel';
import type { Annotation, DocText, TextRange } from '../types';
import { h } from './dom';
import type { DocView } from './view';

/** Largest canvas per page (pixels). Keeps memory in check on tablets. */
const MAX_PIXELS = 5_000_000;
/** How many pages around the visible ones stay drawn. */
const KEEP_AROUND = 2;
const BOX = 1.16;
const FONTS = ['sans-serif', 'serif', 'monospace'];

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
  canvas: HTMLCanvasElement | null;
  text: HTMLElement | null;
  scale: number;
  drawnScale: number;
  token: number;
  task: RenderTask | null;
  visible: boolean;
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
  private annEls: HTMLElement[] = [];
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
      const el = h('div', { class: 'pv-page', 'data-page': pg.page, 'aria-label': `Page ${pg.page}` }, hl);
      const ps: PageState = {
        no: pg.page, w: pg.w ?? 612, h: pg.h ?? 792, el, hl, canvas: null, text: null,
        scale: 1, drawnScale: 0, token: 0, task: null, visible: false,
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
        this.pinch = { d0: dist(), z0: this.zoom, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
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

  private box(ps: PageState, r: PageRect, cls: string): HTMLElement {
    const d = document.createElement('div');
    d.className = cls;
    d.style.cssText =
      `left:calc(var(--s)*${r.x.toFixed(2)}px);top:calc(var(--s)*${r.top.toFixed(2)}px);` +
      `width:calc(var(--s)*${r.w.toFixed(2)}px);height:calc(var(--s)*${r.h.toFixed(2)}px)`;
    ps.hl.append(d);
    return d;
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

  setAnnotations(list: Annotation[]) {
    this.annEls.forEach((e) => e.remove());
    this.annEls = [];
    for (const a of list) {
      let last: { ps: PageState; r: PageRect } | null = null;
      for (const [pageNo, rects] of this.geo.rangeRects(a.ranges)) {
        const ps = this.byNo.get(pageNo);
        if (!ps) continue;
        for (const r of rects) {
          const el = this.box(ps, r, `pv-ann c-${a.color}`);
          el.dataset.id = a.id;
          this.annEls.push(el);
          last = { ps, r };
        }
      }
      if (last && a.comment.trim()) {
        const r = last.r;
        const note = this.box(last.ps, { x: r.x + r.w - 1, top: r.top - r.h * 0.35, w: r.h * 0.7, h: r.h * 0.7 }, 'pv-note');
        this.annEls.push(note);
      }
    }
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

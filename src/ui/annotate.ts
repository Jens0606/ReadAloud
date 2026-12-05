// Marking the document: the popup that appears when text is tapped or
// selected, the pen tools (highlighter, underline, strike-through, drawing,
// sticky notes, eraser), undo and redo, and saving to the database.
// Nothing here ever touches playback, so reading aloud continues throughout.
import {
  annotationAt, compareAnnotations, expandToWords, newId, normalizeRanges, quoteOf, rangesBetween, reanchor,
  simplifyStroke, strokeHit, trimRanges,
} from '../annotations';
import { hexOf, HIGHLIGHT_COLORS, INK_COLORS, QUICK_HIGHLIGHT, QUICK_INK, shownColor, type Swatch } from '../colors';
import { deleteAnnotation, listAnnotations, putAnnotation } from '../db';
import { settings, updateSettings, type ColorTool, type Tool } from '../settings';
import { sentenceAt, type TextModel } from '../textmodel';
import { isTextMark, kindOf, type Annotation, type MarkKind, type TextRange } from '../types';
import { h, icon, toast } from './dom';
import { legend } from './meanings';
import { currentSelection, type DocView, type PagePoint, type TextPos } from './view';

/** Size of a sticky note's icon in page units (it never gets smaller than 30 px on screen). */
export const STICKY = 18;

interface Options {
  docId: string;
  model: TextModel;
  host: HTMLElement;
  onReadFrom(sentence: number): void;
  /** The reader wants to change how a word is said (`sentence`: where it was tapped, or -1). */
  onPronounce(word: string, sentence: number): void;
  onChange(list: Annotation[]): void;
  /** Whether there is something to undo / redo. */
  onHistory(canUndo: boolean, canRedo: boolean): void;
  /** The annotator wants another tool (after a sticky note has been placed). */
  onTool(tool: Tool): void;
}

type Target =
  | { kind: 'sentence'; sentence: number; ranges: TextRange[]; word?: string }
  | { kind: 'selection'; ranges: TextRange[]; word?: string }
  | { kind: 'edit'; ann: Annotation };

/** One mark before and after a change (null = it did not / does not exist). */
interface Change {
  id: string;
  before: Annotation | null;
  after: Annotation | null;
}

interface GestureBase {
  id: number;
  touch: boolean;
  /** where the pointer was last seen */
  lx: number;
  ly: number;
}
type Gesture = GestureBase & (
  | { type: 'text'; kind: MarkKind; color: string; start: TextPos; last: TextPos; x0: number; y0: number; moved: boolean }
  | { type: 'ink'; page: number; color: string; w: number; pts: number[] }
  | { type: 'erase'; changes: Change[] }
  | { type: 'move'; ann: Annotation; before: Annotation; ox: number; oy: number; x0: number; y0: number; moved: boolean }
);

const TEXT_KIND: Partial<Record<Tool, MarkKind>> = { highlight: 'highlight', underline: 'underline', strike: 'strike' };
const KIND_WORD: Record<MarkKind, string> = { highlight: 'highlight', underline: 'underline', strike: 'strike-through', ink: 'pen', note: 'note' };

/** The word at (or just before) a place in a paragraph; '' if there is none. */
export function wordAt(text: string, offset: number): string {
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}'’\-]/u.test(c);
  let at = Math.max(0, Math.min(text.length - 1, offset));
  if (!isWord(text[at]) && isWord(text[at - 1])) at--;
  if (!isWord(text[at])) return '';
  let a = at;
  let b = at + 1;
  while (a > 0 && isWord(text[a - 1])) a--;
  while (b < text.length && isWord(text[b])) b++;
  const word = text.slice(a, b).replace(/^['’\-]+|['’\-]+$/g, '').replace(/['’]s$/i, '');
  return /\p{L}/u.test(word) ? word : '';
}

function clone(a: Annotation): Annotation {
  return {
    ...a,
    ranges: a.ranges.map((r) => ({ ...r })),
    stroke: a.stroke ? { w: a.stroke.w, pts: a.stroke.pts.slice() } : undefined,
    at: a.at ? { ...a.at } : undefined,
  };
}

export class Annotator {
  list: Annotation[] = [];
  tool: Tool = 'hand';
  private prevTool: Tool = 'hand';
  private view: DocView | null = null;
  private pop: HTMLElement;
  private target: Target | null = null;
  private cleanups: (() => void)[] = [];
  private selTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerDown = false;
  private popBusy = false;
  private skipClick = false;

  private gesture: Gesture | null = null;
  /** True while the pointer that just went down must not scroll the page. */
  private block = false;
  private pan: Map<number, { x: number; y: number }> | null = null;
  private raf = 0;

  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];

  constructor(private o: Options) {
    this.pop = h('div', { class: 'ann-pop', role: 'toolbar', 'aria-label': 'Highlight', hidden: true });
    o.host.append(this.pop);
    // Keep a tap on the popup from being treated as "selection cleared".
    this.pop.addEventListener('pointerdown', () => { this.popBusy = true; });
    this.pop.addEventListener('click', () => setTimeout(() => (this.popBusy = false), 50));
  }

  get isOpen() {
    return !this.pop.hidden;
  }

  /** True while the pen (or finger, or mouse) is in the middle of making a mark. */
  get isMarking() {
    return this.gesture !== null;
  }

  async load() {
    this.list = (await listAnnotations(this.o.docId)).sort(compareAnnotations);
    // If the text was extracted again, put highlights back on their quotes.
    const { moved, lost } = reanchor(this.o.model, this.list);
    for (const a of moved) await putAnnotation(a);
    if (lost.length) console.warn(`[notes] ${lost.length} highlight(s) could not be placed after the text changed`);
    this.list.sort(compareAnnotations);
    this.o.onChange(this.list);
  }

  // ---------- tools ----------

  setTool(tool: Tool) {
    if (tool !== this.tool) this.prevTool = this.tool;
    this.tool = tool;
    this.abortGesture();
    this.hide();
    if (tool !== 'hand') window.getSelection()?.removeAllRanges();
    this.showTool();
  }

  /** The tool as it works in the current view (drawing and sticky notes need real pages). */
  private activeTool(): Tool {
    if ((this.tool === 'pen' || this.tool === 'note') && this.view?.kind !== 'pages') return 'hand';
    return this.tool;
  }

  private showTool() {
    if (this.view) this.view.el.dataset.tool = this.activeTool();
  }

  private setToolColor(tool: ColorTool, color: string) {
    updateSettings({ toolColors: { ...settings().toolColors, [tool]: hexOf(color) } });
  }

  // ---------- attaching to a view ----------

  attach(view: DocView) {
    this.detach();
    this.view = view;
    this.showTool();
    const on = (t: EventTarget, type: string, fn: (e: any) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, opts);
      this.cleanups.push(() => t.removeEventListener(type, fn, opts));
    };

    on(view.el, 'click', (e: MouseEvent) => this.onTap(e));
    on(document, 'selectionchange', () => this.onSelectionChange());
    on(window, 'pointerdown', (e: PointerEvent) => {
      this.pointerDown = true;
      if (!this.pop.contains(e.target as Node) && this.target?.kind !== 'selection') this.hide();
    }, { capture: true, passive: true });
    const up = () => {
      this.pointerDown = false;
      this.onSelectionChange();
    };
    on(window, 'pointerup', up, { capture: true, passive: true });
    on(window, 'pointercancel', up, { capture: true, passive: true });
    on(window, 'scroll', () => { if (this.target?.kind !== 'selection' && !this.popBusy) this.hide(); }, { passive: true });

    // Pen, mouse (and finger, if switched on): marking with the chosen tool.
    on(view.el, 'pointerdown', (e: PointerEvent) => this.onDown(e));
    on(view.el, 'pointermove', (e: PointerEvent) => this.onMove(e));
    on(view.el, 'pointerup', (e: PointerEvent) => this.onUp(e, false));
    on(view.el, 'pointercancel', (e: PointerEvent) => this.onUp(e, true));
    on(view.el, 'lostpointercapture', (e: PointerEvent) => { if (this.gesture?.id === e.pointerId) this.onUp(e, true); });
    // The pen also produces touch events. A pointerdown always arrives just
    // before its touchstart, so by now we know whether this touch is making
    // a mark; cancelling the touchstart then stops the page from scrolling.
    on(view.el, 'touchstart', (e: TouchEvent) => { if (this.block && e.cancelable) e.preventDefault(); }, { passive: false });
    on(view.el, 'contextmenu', (e: Event) => {
      if (this.gesture || (e as PointerEvent).pointerType === 'pen') e.preventDefault();
    });
  }

  detach() {
    this.abortGesture();
    this.cleanups.forEach((c) => c());
    this.cleanups = [];
    this.hide();
    if (this.view) delete this.view.el.dataset.tool;
    this.view = null;
  }

  destroy() {
    this.detach();
    this.pop.remove();
  }

  // ---------- pen gestures ----------

  /** Whether this pointer makes marks (rather than scrolling and tapping). */
  private marks(e: PointerEvent): boolean {
    return e.pointerType === 'pen' || e.pointerType === 'mouse' || settings().fingerDraws;
  }

  private toolFor(e: PointerEvent): Tool {
    // While a marking tool is on, the eraser end of a pen (or its side button held down) rubs out.
    const tool = this.activeTool();
    if (tool !== 'hand' && e.pointerType === 'pen' && (e.button === 5 || e.button === 2 || (e.buttons & (32 | 2)) !== 0)) return 'eraser';
    return tool;
  }

  private onDown(e: PointerEvent) {
    this.block = false;
    const view = this.view;
    if (!view) return;
    if (this.gesture) {
      if (e.pointerType === 'touch') {
        // Nothing scrolls while a mark is being made (a resting hand, for one).
        this.block = true;
        // A second finger while one is drawing: stop drawing, move the page with both.
        if (this.gesture.touch) {
          const g = this.gesture;
          this.abortGesture();
          this.pan = new Map([[g.id, { x: g.lx, y: g.ly }], [e.pointerId, { x: e.clientX, y: e.clientY }]]);
        }
        return;
      }
      // A new press of the pen while an old stroke never ended: drop the old one.
      this.abortGesture();
    }
    if (this.pan) {
      if (e.pointerType === 'touch') this.pan.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const x = e.clientX;
    const y = e.clientY;
    const base: GestureBase = { id: e.pointerId, touch: e.pointerType === 'touch', lx: x, ly: y };
    const tool = this.toolFor(e);

    // A sticky note can be dragged to another spot with anything.
    const sticky = (e.target as Element | null)?.closest?.('[data-mark]');
    if (sticky && tool !== 'eraser') {
      const ann = this.byId(sticky.getAttribute('data-mark'));
      const pp = ann?.at ? view.pagePoint?.(x, y, ann.page) : null;
      if (ann?.at && pp) {
        this.begin(e, { ...base, type: 'move', ann, before: clone(ann), ox: pp.x - ann.at.x, oy: pp.y - ann.at.y, x0: x, y0: y, moved: false });
      }
      return;
    }
    if (tool === 'hand' || tool === 'note' || !this.marks(e)) return;

    const kind = TEXT_KIND[tool];
    if (kind) {
      const start = view.locate(x, y);
      if (!start) return; // not on text: the pen scrolls the page instead
      this.begin(e, { ...base, type: 'text', kind, color: settings().toolColors[tool as ColorTool], start, last: start, x0: x, y0: y, moved: false });
    } else if (tool === 'pen') {
      const pp = view.pagePoint?.(x, y);
      if (!pp) return;
      this.begin(e, { ...base, type: 'ink', page: pp.page, color: settings().toolColors.pen, w: settings().penWidth, pts: [round2(pp.x), round2(pp.y)] });
      this.schedule();
    } else if (tool === 'eraser') {
      if (view.pagePoint ? !view.pagePoint(x, y) : !view.locate(x, y)) return;
      this.begin(e, { ...base, type: 'erase', changes: [] });
      this.eraseAt(x, y);
    }
  }

  private begin(e: PointerEvent, g: Gesture) {
    this.gesture = g;
    this.block = true;
    this.hide();
    window.getSelection()?.removeAllRanges();
    if (e.pointerType === 'mouse') e.preventDefault(); // no text selection while marking
    try {
      this.view?.el.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
  }

  private onMove(e: PointerEvent) {
    const g = this.gesture;
    const view = this.view;
    if (!view) return;
    if (!g) {
      if (this.pan) this.movePan(e);
      return;
    }
    if (e.pointerId !== g.id) return;
    const x = e.clientX;
    const y = e.clientY;
    switch (g.type) {
      case 'text':
        if (!g.moved && Math.hypot(x - g.x0, y - g.y0) > 5) g.moved = true;
        if (g.moved) {
          g.last = view.locate(x, y, true) ?? g.last;
          this.schedule();
        }
        break;
      case 'ink': {
        const events = e.getCoalescedEvents?.() ?? [];
        for (const c of events.length ? events : [e]) {
          const pp = view.pagePoint?.(c.clientX, c.clientY, g.page);
          if (!pp) continue;
          const n = g.pts.length;
          if (Math.hypot(pp.x - g.pts[n - 2], pp.y - g.pts[n - 1]) * pp.scale < 1.5) continue;
          g.pts.push(round2(pp.x), round2(pp.y));
        }
        this.schedule();
        break;
      }
      case 'erase': {
        // Check along the way, so a quick flick does not jump over a thin line.
        const steps = Math.max(1, Math.ceil(Math.hypot(x - g.lx, y - g.ly) / 8));
        for (let i = 1; i <= steps; i++) this.eraseAt(g.lx + ((x - g.lx) * i) / steps, g.ly + ((y - g.ly) * i) / steps);
        break;
      }
      case 'move': {
        if (!g.moved && Math.hypot(x - g.x0, y - g.y0) > 6) g.moved = true;
        const pp = g.moved ? view.pagePoint?.(x, y, g.ann.page) : null;
        if (pp && g.ann.at) {
          const size = stickySize(pp);
          g.ann.at = { x: clamp(pp.x - g.ox, 0, pp.w - size), y: clamp(pp.y - g.oy, 0, pp.h - size) };
          g.ann.updatedAt++;
          view.setAnnotations(this.list);
        }
        break;
      }
    }
    g.lx = x;
    g.ly = y;
  }

  private onUp(e: PointerEvent, cancelled: boolean) {
    if (this.pan) {
      this.pan.delete(e.pointerId);
      if (this.pan.size < 2) this.pan = null;
      return;
    }
    const g = this.gesture;
    const view = this.view;
    if (!g || e.pointerId !== g.id) return;
    this.gesture = null;
    this.block = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    try {
      view?.el.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    // Whatever happens next was handled here, so the tap that may follow is not a tap.
    this.skipClick = true;
    setTimeout(() => (this.skipClick = false), 400);

    switch (g.type) {
      case 'text':
        view?.setPreview(null);
        if (cancelled) break;
        if (g.moved) this.addTextMark(g.kind, g.color, this.dragRanges(g));
        else this.tapAt(e.clientX, e.clientY, null);
        break;
      case 'ink':
        view?.setInkPreview?.(null);
        if (!cancelled) this.addInk(g.page, g.color, g.w, g.pts);
        break;
      case 'erase':
        if (g.changes.length) this.record(g.changes);
        break;
      case 'move':
        if (g.moved && !cancelled) {
          this.apply([{ id: g.ann.id, before: g.before, after: clone(g.ann) }]);
        } else if (g.moved) {
          g.ann.at = g.before.at;
          g.ann.updatedAt++;
          view?.setAnnotations(this.list);
        } else if (!cancelled) {
          this.show({ kind: 'edit', ann: g.ann }, e.clientX, e.clientY);
        }
        break;
    }
  }

  /** Drops a mark that is still being drawn (nothing is saved). */
  private abortGesture() {
    const g = this.gesture;
    this.pan = null;
    if (!g) return;
    this.gesture = null;
    this.block = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.view?.setPreview(null);
    this.view?.setInkPreview?.(null);
    if (g.type === 'erase' && g.changes.length) this.record(g.changes);
    if (g.type === 'move' && g.moved) {
      g.ann.at = g.before.at;
      g.ann.updatedAt++;
      this.view?.setAnnotations(this.list);
    }
  }

  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const g = this.gesture;
      if (!g || !this.view) return;
      if (g.type === 'text') this.view.setPreview({ kind: g.kind, color: g.color, ranges: this.dragRanges(g) });
      else if (g.type === 'ink') this.view.setInkPreview?.({ page: g.page, color: g.color, w: g.w, pts: g.pts });
    });
  }

  /** The words between where the pen went down and where it is now. */
  private dragRanges(g: { start: TextPos; last: TextPos }): TextRange[] {
    let ranges = rangesBetween(this.o.model, g.start, g.last);
    // A short stroke inside one word still means that word.
    if (ranges.length === 0) ranges = [{ p: g.start.para, s: g.start.offset, e: g.start.offset + 1 }];
    return trimRanges(this.o.model, expandToWords(this.o.model, ranges));
  }

  /** Two fingers move the page while "mark with a finger" is on. */
  private movePan(e: PointerEvent) {
    const p = this.pan?.get(e.pointerId);
    if (!p || !this.pan) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    window.scrollBy(0, -dy / this.pan.size);
    if (this.view) this.view.el.scrollLeft -= dx / this.pan.size;
  }

  // ---------- finding marks ----------

  private byId(id: string | null): Annotation | null {
    return (id && this.list.find((a) => a.id === id)) || null;
  }

  /** Drawings and sticky notes under a point (newest first), then text marks. */
  private marksAt(x: number, y: number): Annotation[] {
    const view = this.view;
    if (!view) return [];
    const out: Annotation[] = [];
    const pp = view.pagePoint?.(x, y);
    if (pp) {
      const reach = 10 / pp.scale;
      const size = stickySize(pp);
      const onPage = this.list.filter((a) => a.page === pp.page && (a.stroke || a.at)).sort((a, b) => b.createdAt - a.createdAt);
      for (const a of onPage) {
        if (a.at && pp.x >= a.at.x && pp.x <= a.at.x + size && pp.y >= a.at.y && pp.y <= a.at.y + size) out.unshift(a);
        else if (a.stroke && strokeHit(a.stroke, pp.x, pp.y, reach)) out.push(a);
      }
    }
    const pos = view.locate(x, y);
    if (pos) {
      const top = annotationAt(this.list, pos.para, pos.offset);
      if (top) out.push(top);
      for (const a of this.list) {
        if (a !== top && isTextMark(a) && a.ranges.some((r) => r.p === pos.para && pos.offset >= r.s && pos.offset < r.e)) out.push(a);
      }
    }
    return out;
  }

  private eraseAt(x: number, y: number) {
    const g = this.gesture;
    const hits = this.marksAt(x, y);
    if (hits.length === 0) return;
    const changes = hits.map((a) => ({ id: a.id, before: clone(a), after: null }));
    this.apply(changes, false);
    if (g?.type === 'erase') g.changes.push(...changes);
    else this.record(changes);
  }

  // ---------- taps and selections ----------

  private onTap(e: MouseEvent) {
    if (this.skipClick || !this.view) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    this.tapAt(e.clientX, e.clientY, e.target as Element | null);
  }

  private tapAt(x: number, y: number, target: Element | null) {
    const view = this.view;
    if (!view) return;
    const tool = this.activeTool();
    const mark = this.byId(target?.closest?.('[data-mark]')?.getAttribute('data-mark') ?? null) ?? this.marksAt(x, y)[0] ?? null;
    if (tool === 'eraser') {
      if (mark) this.eraseAt(x, y);
      return;
    }
    if (tool === 'note' && (!mark || kindOf(mark) !== 'note')) {
      const pp = view.pagePoint?.(x, y);
      if (pp) this.placeNote(pp);
      return;
    }
    if (mark) return this.show({ kind: 'edit', ann: mark }, x, y);
    const pos = view.locate(x, y);
    if (!pos) return this.hide();
    const si = sentenceAt(this.o.model, pos.para, pos.offset);
    if (si < 0) return this.hide();
    const s = this.o.model.sentences[si];
    const word = wordAt(this.o.model.paras[pos.para]?.text ?? '', pos.offset);
    this.show({ kind: 'sentence', sentence: si, ranges: [{ p: s.para, s: s.start, e: s.end }], word }, x, y);
  }

  private onSelectionChange() {
    if (this.selTimer) clearTimeout(this.selTimer);
    this.selTimer = setTimeout(() => {
      if (!this.view || this.gesture) return;
      const sel = currentSelection(this.view.el);
      if (!sel) {
        if (this.target?.kind === 'selection' && !this.popBusy) this.hide();
        return;
      }
      if (this.pointerDown) return; // wait until the finger lifts
      const ranges = trimRanges(this.o.model, sel.ranges);
      if (ranges.length === 0) return;
      // A selected word or name can be given another pronunciation.
      const one = ranges.length === 1 && ranges[0].e - ranges[0].s <= 60
        ? (this.o.model.paras[ranges[0].p]?.text ?? '').slice(ranges[0].s, ranges[0].e).replace(/\s+/g, ' ').trim()
        : '';
      const word = /[\p{L}\p{N}]/u.test(one) ? one.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : undefined;
      // Below the selection (Android shows its own Copy bar above it).
      this.show({ kind: 'selection', ranges, word }, sel.rect.left + sel.rect.width / 2, sel.rect.bottom, true);
    }, 250);
  }

  // ---------- popup ----------

  /** The kind of mark a new one will be: the tool that is on, or a highlight. */
  private newKind(): { kind: MarkKind; tool: ColorTool } {
    const tool = this.activeTool();
    const kind = TEXT_KIND[tool];
    return kind ? { kind, tool: tool as ColorTool } : { kind: 'highlight', tool: 'highlight' };
  }

  private show(target: Target, x: number, y: number, belowSelection = false, more = false) {
    this.target = target;
    const kind = target.kind === 'edit' ? kindOf(target.ann) : this.newKind().kind;
    const light = kind === 'highlight' || kind === 'note';
    const current = target.kind === 'edit' ? hexOf(target.ann.color) : null;
    const quick = light ? QUICK_HIGHLIGHT : QUICK_INK;
    const custom: Swatch[] = settings().customColors.map((c, i) => ({ css: c, label: `My colour ${i + 1}` }));
    const offered = more ? [...(light ? HIGHLIGHT_COLORS : INK_COLORS), ...custom] : quick;
    // Drawings are not told apart by colour; every other mark shows what its colour stands for.
    const meanings = kind === 'ink' ? {} : settings().colorMeanings;
    const dots = offered.map((c) => {
      const meaning = meanings[hexOf(c.css)];
      const b = h('button', {
        class: 'ann-dot' + (c.css === current ? ' on' : ''), type: 'button',
        'aria-label': `${c.label} ${KIND_WORD[kind]}${meaning ? `: ${meaning}` : ''}`, title: meaning ? `${c.label} = ${meaning}` : c.label,
        style: `--c:${shownColor(light ? 'highlight' : kind, c.css)}`,
      });
      b.onclick = () => this.pickColor(c.css);
      return b;
    });
    if (!more) {
      const all = h('button', { class: 'ann-dot more', type: 'button', 'aria-label': 'More colours', title: 'More colours' }, icon('dots'));
      all.onclick = () => this.show(target, x, y, belowSelection, true);
      dots.push(all);
    }
    const parts: HTMLElement[] = [];
    const sentence = target.kind === 'sentence'
      ? target.sentence
      : target.kind === 'edit' && target.ann.ranges[0]
        ? sentenceAt(this.o.model, target.ann.ranges[0].p, target.ann.ranges[0].s)
        : -1;
    if (sentence >= 0) {
      const read = h('button', { class: 'ann-btn read', type: 'button' }, icon('play'), h('span', {}, 'Read from here'));
      read.onclick = () => { this.hide(); this.o.onReadFrom(sentence); };
      parts.push(read);
    }
    parts.push(h('div', { class: 'ann-dots' + (more ? ' all' : '') }, ...dots));
    if (kind !== 'ink') {
      const has = target.kind === 'edit' && target.ann.comment.trim();
      const comment = h('button', { class: 'ann-btn', type: 'button', 'aria-label': has ? 'Edit the note' : 'Add a note' }, icon('note'),
        h('span', {}, has ? 'Edit note' : 'Note'));
      comment.onclick = () => this.editComment();
      parts.push(comment);
    }
    const word = target.kind === 'edit' ? undefined : target.word;
    if (word) {
      const first = target.kind === 'edit' ? undefined : target.ranges[0];
      const say = h('button', { class: 'ann-btn say', type: 'button', 'aria-label': `Change how “${word}” is said aloud`, title: `Change how “${word}” is said aloud` }, icon('voice'), h('span', {}, 'Pronounce'));
      say.onclick = () => {
        const at = sentence >= 0 ? sentence : first ? sentenceAt(this.o.model, first.p, first.s) : -1;
        window.getSelection()?.removeAllRanges();
        this.hide();
        this.o.onPronounce(word, at);
      };
      parts.push(say);
    }
    if (target.kind === 'edit') {
      const del = h('button', { class: 'ann-btn danger', type: 'button', 'aria-label': 'Remove this mark' }, icon('trash'), h('span', {}, 'Remove'));
      del.onclick = () => { this.remove(target.ann); this.hide(); };
      parts.push(del);
    }
    const note = target.kind === 'edit' && target.ann.comment.trim()
      ? h('div', { class: 'ann-note' }, target.ann.comment.trim())
      : null;
    const key = kind === 'ink' ? null : legend(offered.map((c) => ({ key: c.css, color: shownColor(light ? 'highlight' : kind, c.css) })));
    this.pop.replaceChildren(h('div', { class: 'ann-row' }, ...parts), key ?? '', note ?? '');
    this.pop.hidden = false;

    // Place it near the point, inside the screen and clear of the audio bar.
    const w = this.pop.offsetWidth;
    const ht = this.pop.offsetHeight;
    const maxBottom = window.innerHeight - 150;
    let top = belowSelection ? y + 44 : y + 24;
    if (top + ht > maxBottom) top = belowSelection ? Math.max(84, maxBottom - ht) : Math.max(84, y - ht - 28);
    this.pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2)) + 'px';
    this.pop.style.top = top + 'px';
  }

  hide() {
    if (this.pop.hidden) return;
    this.pop.hidden = true;
    this.target = null;
    this.popBusy = false;
  }

  private pickColor(color: string) {
    const t = this.target;
    if (!t) return;
    if (t.kind === 'edit') {
      this.update(t.ann, { color: hexOf(color) });
      this.hide();
      return;
    }
    const { kind, tool } = this.newKind();
    this.setToolColor(tool, color); // the tool keeps the colour that was just chosen
    this.addTextMark(kind, color, t.ranges);
    window.getSelection()?.removeAllRanges();
    this.hide();
  }

  private editComment() {
    const t = this.target;
    if (!t) return;
    const { kind, tool } = this.newKind();
    const ann = t.kind === 'edit' ? t.ann : this.addTextMark(kind, settings().toolColors[tool], t.ranges);
    window.getSelection()?.removeAllRanges();
    this.hide();
    if (ann) this.commentDialog(ann);
  }

  /** A small dialog for writing a note. Playback keeps going behind it. */
  commentDialog(ann: Annotation, isNew = false) {
    const sticky = kindOf(ann) === 'note';
    const area = h('textarea', { class: 'text-area', rows: 5, placeholder: 'Write your note…', 'aria-label': 'Note' });
    area.value = ann.comment;
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save note');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const form = h('form', { method: 'dialog' },
      h('h2', {}, sticky ? 'Sticky note' : 'Note'),
      ann.quote
        ? h('blockquote', { class: 'ann-quote', style: `--c:${shownColor(kindOf(ann), ann.color)}` }, ann.quote.length > 220 ? ann.quote.slice(0, 220) + '…' : ann.quote)
        : null,
      area,
      h('div', { class: 'dialog-actions' }, cancel, save),
    );
    const d = h('dialog', { class: 'dialog wide' }, form);
    document.body.append(d);
    d.addEventListener('close', () => {
      d.remove();
      // A sticky note is placed one at a time: back to the tool used before.
      if (isNew && this.tool === 'note') this.o.onTool(this.prevTool === 'note' ? 'hand' : this.prevTool);
    });
    cancel.onclick = () => d.close();
    form.onsubmit = (e) => {
      e.preventDefault();
      const comment = area.value.trim();
      if (isNew) {
        if (comment) this.apply([{ id: ann.id, before: null, after: { ...ann, comment } }]);
      } else {
        const now = this.byId(ann.id);
        if (now) this.update(now, { comment });
      }
      d.close();
    };
    d.showModal();
    area.focus();
  }

  private placeNote(pp: PagePoint) {
    const size = stickySize(pp);
    const now = Date.now();
    this.commentDialog({
      id: newId(), docId: this.o.docId, kind: 'note', ranges: [], color: settings().toolColors.note, comment: '', quote: '',
      page: pp.page, at: { x: round2(clamp(pp.x - size / 2, 0, pp.w - size)), y: round2(clamp(pp.y - size / 2, 0, pp.h - size)) },
      createdAt: now, updatedAt: now,
    }, true);
  }

  // ---------- data ----------

  /**
   * Marks text. A mark that overlaps one of the same kind and colour is
   * joined to it, so going over the same words twice does not stack up.
   */
  addTextMark(kind: MarkKind, color: string, rawRanges: TextRange[]): Annotation | null {
    const model = this.o.model;
    let ranges = trimRanges(model, rawRanges);
    if (ranges.length === 0) return null;
    color = hexOf(color);
    const overlapping = this.list.filter((a) =>
      kindOf(a) === kind && hexOf(a.color) === color &&
      a.ranges.some((r) => ranges.some((q) => q.p === r.p && q.s < r.e && q.e > r.s)));
    const now = Date.now();
    if (overlapping.length === 0) {
      const ann: Annotation = {
        id: newId(), docId: this.o.docId, kind, ranges, color, comment: '',
        quote: quoteOf(model, ranges), page: model.paras[ranges[0].p]?.page ?? 1,
        createdAt: now, updatedAt: now,
      };
      this.apply([{ id: ann.id, before: null, after: ann }]);
      return this.byId(ann.id);
    }
    overlapping.sort((a, b) => a.createdAt - b.createdAt);
    const keep = overlapping[0];
    ranges = normalizeRanges([...ranges, ...overlapping.flatMap((a) => a.ranges)]);
    const comments = [...new Set(overlapping.map((a) => a.comment.trim()).filter(Boolean))];
    const merged: Annotation = {
      ...clone(keep), ranges, comment: comments.join('\n'), quote: quoteOf(model, ranges),
      page: model.paras[ranges[0].p]?.page ?? keep.page, updatedAt: Math.max(now, keep.updatedAt + 1),
    };
    this.apply([
      { id: keep.id, before: clone(keep), after: merged },
      ...overlapping.slice(1).map((a) => ({ id: a.id, before: clone(a), after: null })),
    ]);
    return this.byId(keep.id);
  }

  private addInk(page: number, color: string, w: number, raw: number[]) {
    const pts = simplifyStroke(raw, 0.25);
    if (pts.length < 2) return;
    const now = Date.now();
    const ann: Annotation = {
      id: newId(), docId: this.o.docId, kind: 'ink', ranges: [], color: hexOf(color), comment: '', quote: '',
      page, stroke: { w, pts }, createdAt: now, updatedAt: now,
    };
    this.apply([{ id: ann.id, before: null, after: ann }]);
  }

  update(ann: Annotation, patch: Partial<Pick<Annotation, 'color' | 'comment'>>) {
    const after = { ...clone(ann), ...patch, updatedAt: Math.max(Date.now(), ann.updatedAt + 1) };
    this.apply([{ id: ann.id, before: clone(ann), after }]);
  }

  /** Removes marks (one step for undo). */
  remove(...anns: Annotation[]) {
    if (anns.length) this.apply(anns.map((a) => ({ id: a.id, before: clone(a), after: null })));
  }

  private apply(changes: Change[], record = true) {
    for (const c of changes) {
      const i = this.list.findIndex((a) => a.id === c.id);
      if (c.after) {
        const copy = clone(c.after);
        if (i >= 0) this.list[i] = copy;
        else this.list.push(copy);
        putAnnotation(copy).catch((e) => toast(`Could not save the mark: ${e.message}`));
      } else {
        if (i >= 0) this.list.splice(i, 1);
        deleteAnnotation(c.id).catch((e) => toast(`Could not remove the mark: ${e.message}`));
      }
    }
    this.list.sort(compareAnnotations);
    if (record) this.record(changes);
    this.o.onChange(this.list);
  }

  // ---------- undo / redo ----------

  private record(changes: Change[]) {
    this.undoStack.push(changes);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.tellHistory();
  }

  private tellHistory() {
    this.o.onHistory(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.hide();
    this.apply(step.map((c) => ({ id: c.id, before: c.after, after: c.before })).reverse(), false);
    this.redoStack.push(step);
    this.tellHistory();
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.hide();
    this.apply(step, false);
    this.undoStack.push(step);
    this.tellHistory();
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), n));
/** How big a sticky note's icon is on this page, in page units. */
const stickySize = (pp: PagePoint) => Math.max(STICKY, 30 / pp.scale);

// Highlights and comments: the popup that appears when text is tapped or
// selected, S Pen drag-to-highlight, and saving to the database.
// Nothing here ever touches playback, so reading aloud continues throughout.
import { annotationAt, COLORS, compareAnnotations, expandToWords, newId, quoteOf, reanchor, trimRanges } from '../annotations';
import { deleteAnnotation, listAnnotations, putAnnotation } from '../db';
import { settings, updateSettings } from '../settings';
import { sentenceAt, type TextModel } from '../textmodel';
import type { Annotation, HighlightColor, TextRange } from '../types';
import { h, icon, toast } from './dom';
import { currentSelection, domPoint, locatePoint, type DocView, type TextPos } from './view';

interface Options {
  docId: string;
  model: TextModel;
  host: HTMLElement;
  onReadFrom(sentence: number): void;
  onChange(list: Annotation[]): void;
}

type Target =
  | { kind: 'sentence'; sentence: number; ranges: TextRange[] }
  | { kind: 'selection'; ranges: TextRange[] }
  | { kind: 'edit'; ann: Annotation };

export class Annotator {
  list: Annotation[] = [];
  private view: DocView | null = null;
  private pop: HTMLElement;
  private target: Target | null = null;
  private cleanups: (() => void)[] = [];
  private selTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerDown = false;
  private popBusy = false;
  private pen: { start: TextPos; moved: boolean; id: number } | null = null;
  private skipClick = false;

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

  async load() {
    this.list = (await listAnnotations(this.o.docId)).sort(compareAnnotations);
    // If the text was extracted again, put highlights back on their quotes.
    const { moved, lost } = reanchor(this.o.model, this.list);
    for (const a of moved) await putAnnotation(a);
    if (lost.length) console.warn(`[notes] ${lost.length} highlight(s) could not be placed after the text changed`);
    this.list.sort(compareAnnotations);
    this.o.onChange(this.list);
  }

  // ---------- attaching to a view ----------

  attach(view: DocView) {
    this.detach();
    this.view = view;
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

    // S Pen: dragging across text highlights it directly.
    on(view.el, 'pointerdown', (e: PointerEvent) => {
      if (e.pointerType !== 'pen' || e.button > 0) return;
      const start = locatePoint(e.clientX, e.clientY);
      if (start) this.pen = { start, moved: false, id: e.pointerId };
    });
    // The pen also produces touch events; cancelling the first one stops the
    // page from scrolling while the pen draws a highlight.
    on(view.el, 'touchstart', (e: TouchEvent) => { if (this.pen && e.cancelable) e.preventDefault(); }, { passive: false });
    on(view.el, 'pointermove', (e: PointerEvent) => {
      if (!this.pen || e.pointerId !== this.pen.id) return;
      const pos = locatePoint(e.clientX, e.clientY);
      if (!pos) return;
      if (pos.para !== this.pen.start.para || Math.abs(pos.offset - this.pen.start.offset) > 1) this.pen.moved = true;
      if (this.pen.moved) this.selectBetween(this.pen.start, pos);
    });
    on(view.el, 'pointerup', (e: PointerEvent) => {
      if (!this.pen || e.pointerId !== this.pen.id) return;
      const moved = this.pen.moved;
      this.pen = null;
      if (!moved) return; // a pen tap is handled like any tap
      this.skipClick = true;
      setTimeout(() => (this.skipClick = false), 400);
      const sel = currentSelection(view.el);
      window.getSelection()?.removeAllRanges();
      if (!sel) return;
      const ann = this.create(expandToWords(this.o.model, sel.ranges), settings().hlColor);
      if (ann) this.show({ kind: 'edit', ann }, e.clientX, e.clientY);
    });
    on(view.el, 'pointercancel', () => { this.pen = null; });
  }

  detach() {
    this.cleanups.forEach((c) => c());
    this.cleanups = [];
    this.hide();
    this.view = null;
  }

  destroy() {
    this.detach();
    this.pop.remove();
  }

  private selectBetween(a: TextPos, b: TextPos) {
    if (!this.view) return;
    const forward = a.para < b.para || (a.para === b.para && a.offset <= b.offset);
    const [from, to] = forward ? [a, b] : [b, a];
    const p1 = domPoint(this.view.el, from);
    const p2 = domPoint(this.view.el, to);
    const sel = window.getSelection();
    if (!p1 || !p2 || !sel) return;
    const r = document.createRange();
    try {
      r.setStart(p1.node, p1.offset);
      r.setEnd(p2.node, p2.offset);
    } catch {
      return;
    }
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // ---------- events ----------

  private onTap(e: MouseEvent) {
    if (this.skipClick || !this.view) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const pos = locatePoint(e.clientX, e.clientY);
    if (!pos) return this.hide();
    const ann = annotationAt(this.list, pos.para, pos.offset);
    if (ann) return this.show({ kind: 'edit', ann }, e.clientX, e.clientY);
    const si = sentenceAt(this.o.model, pos.para, pos.offset);
    if (si < 0) return this.hide();
    const s = this.o.model.sentences[si];
    this.show({ kind: 'sentence', sentence: si, ranges: [{ p: s.para, s: s.start, e: s.end }] }, e.clientX, e.clientY);
  }

  private onSelectionChange() {
    if (this.selTimer) clearTimeout(this.selTimer);
    this.selTimer = setTimeout(() => {
      if (!this.view || this.pen) return;
      const sel = currentSelection(this.view.el);
      if (!sel) {
        if (this.target?.kind === 'selection' && !this.popBusy) this.hide();
        return;
      }
      if (this.pointerDown) return; // wait until the finger lifts
      const ranges = trimRanges(this.o.model, sel.ranges);
      if (ranges.length === 0) return;
      // Below the selection (Android shows its own Copy bar above it).
      this.show({ kind: 'selection', ranges }, sel.rect.left + sel.rect.width / 2, sel.rect.bottom, true);
    }, 250);
  }

  // ---------- popup ----------

  private show(target: Target, x: number, y: number, belowSelection = false) {
    this.target = target;
    const current = target.kind === 'edit' ? target.ann.color : null;
    const dots = COLORS.map((c) => {
      const b = h('button', {
        class: 'ann-dot' + (c.id === current ? ' on' : ''), type: 'button',
        'aria-label': `${c.label} highlight`, title: c.label, style: `--c:${c.css}`,
      });
      b.onclick = () => this.pickColor(c.id);
      return b;
    });
    const comment = h('button', { class: 'ann-btn', type: 'button', 'aria-label': 'Add a comment' }, icon('note'),
      h('span', {}, target.kind === 'edit' && target.ann.comment.trim() ? 'Edit note' : 'Note'));
    comment.onclick = () => this.editComment();
    const parts: (HTMLElement | null)[] = [h('div', { class: 'ann-dots' }, ...dots), comment];
    if (target.kind === 'edit') {
      const del = h('button', { class: 'ann-btn danger', type: 'button', 'aria-label': 'Remove highlight' }, icon('trash'), h('span', {}, 'Remove'));
      del.onclick = () => { this.remove(target.ann); this.hide(); };
      parts.push(del);
    }
    const sentence = target.kind === 'sentence'
      ? target.sentence
      : target.kind === 'edit' && target.ann.ranges[0]
        ? sentenceAt(this.o.model, target.ann.ranges[0].p, target.ann.ranges[0].s)
        : -1;
    if (sentence >= 0) {
      const read = h('button', { class: 'ann-btn read', type: 'button' }, icon('play'), h('span', {}, 'Read from here'));
      read.onclick = () => { this.hide(); this.o.onReadFrom(sentence); };
      parts.unshift(read);
    }
    const note = target.kind === 'edit' && target.ann.comment.trim()
      ? h('div', { class: 'ann-note' }, target.ann.comment.trim())
      : null;
    this.pop.replaceChildren(h('div', { class: 'ann-row' }, ...parts.filter(Boolean) as HTMLElement[]), note ?? '');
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

  private pickColor(color: HighlightColor) {
    const t = this.target;
    if (!t) return;
    updateSettings({ hlColor: color });
    if (t.kind === 'edit') {
      this.update(t.ann, { color });
      this.hide();
      return;
    }
    this.create(t.ranges, color);
    window.getSelection()?.removeAllRanges();
    this.hide();
  }

  private editComment() {
    const t = this.target;
    if (!t) return;
    const ann = t.kind === 'edit' ? t.ann : this.create(t.ranges, settings().hlColor);
    window.getSelection()?.removeAllRanges();
    this.hide();
    if (ann) this.commentDialog(ann);
  }

  /** A small dialog for writing a note. Playback keeps going behind it. */
  commentDialog(ann: Annotation) {
    const area = h('textarea', { class: 'text-area', rows: 5, placeholder: 'Write your note…', 'aria-label': 'Note' });
    area.value = ann.comment;
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save note');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'Note'),
      h('blockquote', { class: 'ann-quote', style: `--c:${COLORS.find((c) => c.id === ann.color)?.css}` }, ann.quote.length > 220 ? ann.quote.slice(0, 220) + '…' : ann.quote),
      area,
      h('div', { class: 'dialog-actions' }, cancel, save),
    );
    const d = h('dialog', { class: 'dialog wide' }, form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());
    cancel.onclick = () => d.close();
    form.onsubmit = (e) => {
      e.preventDefault();
      this.update(ann, { comment: area.value.trim() });
      d.close();
    };
    d.showModal();
    area.focus();
  }

  // ---------- data ----------

  create(rawRanges: TextRange[], color: HighlightColor): Annotation | null {
    const ranges = trimRanges(this.o.model, rawRanges);
    if (ranges.length === 0) return null;
    const now = Date.now();
    const ann: Annotation = {
      id: newId(), docId: this.o.docId, ranges, color, comment: '',
      quote: quoteOf(this.o.model, ranges), page: this.o.model.paras[ranges[0].p]?.page ?? 1,
      createdAt: now, updatedAt: now,
    };
    this.list.push(ann);
    this.commit(ann);
    return ann;
  }

  update(ann: Annotation, patch: Partial<Pick<Annotation, 'color' | 'comment'>>) {
    Object.assign(ann, patch, { updatedAt: Date.now() });
    this.commit(ann);
  }

  remove(ann: Annotation) {
    this.list = this.list.filter((a) => a.id !== ann.id);
    deleteAnnotation(ann.id).catch((e) => toast(`Could not remove the highlight: ${e.message}`));
    this.o.onChange(this.list);
  }

  private commit(ann: Annotation) {
    this.list.sort(compareAnnotations);
    putAnnotation(ann).catch((e) => toast(`Could not save the highlight: ${e.message}`));
    this.o.onChange(this.list);
  }
}

// Reflowed text view: the document as clean paragraphs.
import { COLORS } from '../annotations';
import type { TextModel } from '../textmodel';
import type { Annotation, TextRange } from '../types';
import { h } from './dom';
import { paintHighlight, rangeForOffsets } from './ranges';
import type { DocView } from './view';

export class TextView implements DocView {
  readonly kind = 'text' as const;
  readonly el: HTMLElement;
  private sentenceEls: HTMLElement[] = [];
  private paraEls: HTMLElement[] = [];
  private active: HTMLElement | null = null;

  constructor(model: TextModel) {
    const article = h('article', { class: 'reader-text', lang: 'en' });
    const { paras, sentences } = model;
    const frag = document.createDocumentFragment();
    const pages = new Map<number, HTMLElement>();
    for (const p of paras) {
      let section = pages.get(p.page);
      if (!section) {
        section = h('section', { class: 'page', 'data-page': p.page }, h('div', { class: 'page-marker' }, `Page ${p.page}`));
        pages.set(p.page, section);
        frag.append(section);
      }
      const pe = h('p', { 'data-p': p.index, 'data-o': 0 });
      let cursor = 0;
      for (let k = 0; k < p.sentenceCount; k++) {
        const s = sentences[p.firstSentence + k];
        if (s.start > cursor) pe.append(p.text.slice(cursor, s.start));
        const se = h('span', { class: 's', 'data-s': s.index }, s.text);
        this.sentenceEls[s.index] = se;
        pe.append(se);
        cursor = s.end;
      }
      if (cursor < p.text.length) pe.append(p.text.slice(cursor));
      this.paraEls[p.index] = pe;
      section.append(pe);
    }
    if (paras.length === 0) frag.append(h('p', { class: 'muted' }, 'No readable text was found in this PDF.'));
    article.append(frag);
    this.el = article;
  }

  setActiveSentence(i: number | null) {
    const el = i === null ? null : this.sentenceEls[i] ?? null;
    if (this.active === el) return;
    this.active?.classList.remove('active');
    el?.classList.add('active');
    this.active = el;
    this.clearWord();
  }

  setActiveWord(i: number, start: number, end: number) {
    const el = this.sentenceEls[i];
    if (!el) return;
    const r = rangeForOffsets(el, start, end);
    paintHighlight('tts-word', r ? [r] : [], 5);
  }

  clearWord() {
    paintHighlight('tts-word', []);
  }

  sentenceRect(i: number): DOMRect | null {
    return this.sentenceEls[i]?.getBoundingClientRect() ?? null;
  }

  scrollToSentence(i: number, behavior: ScrollBehavior) {
    const el = this.sentenceEls[i];
    if (el) this.scrollToRect(el.getBoundingClientRect(), behavior);
  }

  scrollToRange(r: TextRange, behavior: ScrollBehavior) {
    const pe = this.paraEls[r.p];
    if (!pe) return;
    const range = rangeForOffsets(pe, r.s, r.e);
    this.scrollToRect(range?.getBoundingClientRect() ?? pe.getBoundingClientRect(), behavior);
  }

  private scrollToRect(r: DOMRect, behavior: ScrollBehavior) {
    const y = window.scrollY + r.top - (window.innerHeight - 170) * 0.3;
    window.scrollTo({ top: Math.max(0, y), behavior });
  }

  setAnnotations(list: Annotation[]) {
    const noted: Range[] = [];
    for (const c of COLORS) {
      const ranges: Range[] = [];
      for (const a of list) {
        if (a.color !== c.id) continue;
        for (const r of a.ranges) {
          const pe = this.paraEls[r.p];
          const range = pe ? rangeForOffsets(pe, r.s, r.e) : null;
          if (!range) continue;
          ranges.push(range);
          if (a.comment.trim()) noted.push(range);
        }
      }
      paintHighlight('hl-' + c.id, ranges);
    }
    paintHighlight('hl-note', noted);
  }

  destroy() {
    this.clearWord();
    for (const c of COLORS) paintHighlight('hl-' + c.id, []);
    paintHighlight('hl-note', []);
    this.el.remove();
  }
}

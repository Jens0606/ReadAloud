// Reflowed text view: the document as clean paragraphs.
import { colorKey, hexOf, shownColor } from '../colors';
import type { TextModel } from '../textmodel';
import { isTextMark, kindOf, type Annotation, type MarkKind, type TextRange } from '../types';
import { h } from './dom';
import { paintHighlight, rangeForOffsets } from './ranges';
import { locatePoint, type DocView, type MarkPreview, type TextPos } from './view';

// Each colour of each kind of mark is a named CSS highlight; its style rule is
// written the first time that colour is used.
const PREFIX: Record<string, string> = { highlight: 'hl', underline: 'ul', strike: 'st' };
const defined = new Set<string>();
let sheet: HTMLStyleElement | null = null;

function markName(kind: MarkKind, color: string): string {
  const name = `${PREFIX[kind] ?? 'hl'}-${colorKey(color)}`;
  if (!defined.has(name)) {
    defined.add(name);
    if (!sheet) {
      sheet = document.createElement('style');
      document.head.append(sheet);
    }
    const c = shownColor(kind, color);
    const style = kind === 'underline'
      ? `text-decoration-line:underline;text-decoration-color:${c};text-decoration-thickness:0.11em;text-underline-offset:0.18em`
      : kind === 'strike'
        ? `text-decoration-line:line-through;text-decoration-color:${c};text-decoration-thickness:0.11em`
        : `background-color:${c};color:#1d1d1f`;
    // The second name is the same look for a mark that is still being drawn.
    sheet.append(`::highlight(${name}),::highlight(p-${name}){${style}}\n`);
  }
  return name;
}

export class TextView implements DocView {
  readonly kind = 'text' as const;
  readonly el: HTMLElement;
  private sentenceEls: HTMLElement[] = [];
  private paraEls: HTMLElement[] = [];
  private active: HTMLElement | null = null;
  /** One entry per page that has text: its element and its first and last sentence. */
  private sections: { page: number; el: HTMLElement; marker: HTMLElement; first: number; last: number }[] = [];

  constructor(model: TextModel) {
    const article = h('article', { class: 'reader-text', lang: 'en' });
    const { paras, sentences } = model;
    const frag = document.createDocumentFragment();
    const pages = new Map<number, HTMLElement>();
    for (const p of paras) {
      let section = pages.get(p.page);
      if (!section) {
        const marker = h('div', { class: 'page-marker' }, `Page ${p.page}`);
        section = h('section', { class: 'page', 'data-page': p.page }, marker);
        pages.set(p.page, section);
        frag.append(section);
        this.sections.push({ page: p.page, el: section, marker, first: p.firstSentence, last: p.firstSentence - 1 });
      }
      const sec = this.sections[this.sections.length - 1];
      sec.last = Math.max(sec.last, p.firstSentence + p.sentenceCount - 1);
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

  private painted = new Set<string>();
  private previewName: string | null = null;

  private rangesOf(ranges: TextRange[]): Range[] {
    const out: Range[] = [];
    for (const r of ranges) {
      const pe = this.paraEls[r.p];
      const range = pe ? rangeForOffsets(pe, r.s, r.e) : null;
      if (range) out.push(range);
    }
    return out;
  }

  /** Drawings and sticky notes belong to the real pages and are not shown here. */
  setAnnotations(list: Annotation[]) {
    const groups = new Map<string, Range[]>();
    const noted: Range[] = [];
    for (const a of list) {
      if (!isTextMark(a)) continue;
      const name = markName(kindOf(a), hexOf(a.color));
      const ranges = this.rangesOf(a.ranges);
      groups.set(name, [...(groups.get(name) ?? []), ...ranges]);
      if (a.comment.trim()) noted.push(...ranges);
    }
    for (const name of this.painted) if (!groups.has(name)) paintHighlight(name, []);
    this.painted = new Set(groups.keys());
    // Underlines and strike-throughs are painted above highlights.
    for (const [name, ranges] of groups) paintHighlight(name, ranges, name.startsWith('hl') ? 0 : 1);
    paintHighlight('hl-note', noted, 2);
  }

  setPreview(p: MarkPreview | null) {
    if (this.previewName) paintHighlight(this.previewName, []);
    this.previewName = null;
    if (!p) return;
    this.previewName = 'p-' + markName(p.kind, hexOf(p.color));
    paintHighlight(this.previewName, this.rangesOf(p.ranges), 3);
  }

  locate(x: number, y: number): TextPos | null {
    return locatePoint(x, y);
  }

  scrollToPage(page: number, _y: number | null, behavior: ScrollBehavior) {
    const section = this.el.querySelector(`section[data-page="${page}"]`);
    if (section) window.scrollTo({ top: Math.max(0, window.scrollY + section.getBoundingClientRect().top - 84), behavior });
  }

  private findHits: TextRange[] | null = null;
  private findRanges: (Range | null)[] = [];

  setSearch(hits: TextRange[], current: number) {
    if (hits !== this.findHits) {
      this.findHits = hits;
      this.findRanges = hits.map((r) => this.rangesOf([r])[0] ?? null);
      paintHighlight('find', this.findRanges.filter((r): r is Range => !!r), 4);
    }
    const cur = this.findRanges[current];
    paintHighlight('find-cur', cur ? [cur] : [], 6);
  }

  /** The page section at a height on screen (the last one when below them all). */
  private sectionAt(y: number) {
    const secs = this.sections;
    let lo = 0;
    let hi = secs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (secs[mid].el.getBoundingClientRect().bottom <= y) lo = mid + 1;
      else hi = mid;
    }
    return secs[Math.min(lo, secs.length - 1)];
  }

  pageAtY(y: number): number | null {
    return this.sectionAt(y)?.page ?? null;
  }

  sentenceAtY(y: number): number | null {
    // First the page (pages off screen are not laid out in detail), then the sentence on it.
    const sec = this.sectionAt(y);
    if (!sec || sec.last < sec.first) return null;
    let a = sec.first;
    let b = sec.last;
    while (a < b) {
      const mid = (a + b) >> 1;
      const r = this.sentenceEls[mid]?.getBoundingClientRect();
      if (!r || r.bottom <= y) a = mid + 1;
      else b = mid;
    }
    return a;
  }

  setBookmarks(pages: number[]) {
    const on = new Set(pages);
    for (const s of this.sections) s.marker.classList.toggle('bookmarked', on.has(s.page));
  }

  destroy() {
    this.clearWord();
    this.setPreview(null);
    for (const name of this.painted) paintHighlight(name, []);
    paintHighlight('hl-note', []);
    paintHighlight('find', []);
    paintHighlight('find-cur', []);
    this.el.remove();
  }
}

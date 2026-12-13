// Reflowed text view: the document as clean paragraphs.
import { colorKey, hexOf, shownColor } from '../colors';
import { bionicPieces, inkOnDark } from '../look';
import type { TextModel } from '../textmodel';
import { isTextMark, kindOf, type Annotation, type MarkKind, type TextRange } from '../types';
import type { Figure, Figures } from '../figures';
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
    const style = (c: string) => kind === 'underline'
      ? `text-decoration-line:underline;text-decoration-color:${c};text-decoration-thickness:0.11em;text-underline-offset:0.18em`
      : kind === 'strike'
        ? `text-decoration-line:line-through;text-decoration-color:${c};text-decoration-thickness:0.11em`
        : `background-color:${c};color:#1d1d1f`;
    const c = shownColor(kind, color);
    // The second name is the same look for a mark that is still being drawn.
    sheet.append(`::highlight(${name}),::highlight(p-${name}){${style(c)}}\n`);
    // Dark lines would vanish on a dark background: there they are drawn lighter.
    const onDark = kind === 'highlight' ? c : inkOnDark(c);
    if (onDark !== c) {
      sheet.append(`:root[data-dark] ::highlight(${name}),:root[data-dark] ::highlight(p-${name}){${style(onDark)}}\n`);
      sheet.append(`@media (prefers-color-scheme:dark){:root:not([data-paper]) ::highlight(${name}),:root:not([data-paper]) ::highlight(p-${name}){${style(onDark)}}}\n`);
    }
  }
  return name;
}

interface Section {
  page: number;
  el: HTMLElement;
  marker: HTMLElement;
  first: number;
  last: number;
  firstPara: number;
  lastPara: number;
  /** close enough to the screen to be worth preparing */
  near: boolean;
  /** shown with bold word starts right now */
  bionic: boolean;
  /** its pictures have been asked for */
  pics?: boolean;
}

/** Where the pictures of a PDF come from, and where each paragraph sits on its page. */
export interface Pictures {
  figures: Figures;
  /** paragraph → top on its page, in page units */
  tops: Map<number, number>;
}

export class TextView implements DocView {
  readonly kind = 'text' as const;
  readonly el: HTMLElement;
  private sentenceEls: HTMLElement[] = [];
  private paraEls: HTMLElement[] = [];
  private active: HTMLElement | null = null;
  /** One entry per page that has text: its element, and its first and last sentence and paragraph. */
  private sections: Section[] = [];
  private bionic = false;
  private io: IntersectionObserver | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  /** `headings`: paragraph → level 0–2, for documents that know their headings (shown larger). */
  constructor(private model: TextModel, bionic = false, headings?: Map<number, number>, private pictures?: Pictures) {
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
        this.sections.push({
          page: p.page, el: section, marker, first: p.firstSentence, last: p.firstSentence - 1,
          firstPara: p.index, lastPara: p.index, near: false, bionic: false,
        });
      }
      const sec = this.sections[this.sections.length - 1];
      sec.last = Math.max(sec.last, p.firstSentence + p.sentenceCount - 1);
      sec.lastPara = p.index;
      const pe = h('p', { 'data-p': p.index, 'data-o': 0 });
      const level = headings?.get(p.index);
      if (level !== undefined) pe.className = `hd hd-${level}`;
      else if (/^[•▪◦‣]\s/.test(p.text)) pe.className = 'li';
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
    if (paras.length === 0) frag.append(h('p', { class: 'muted' }, 'No readable text was found in this document.'));
    article.append(frag);
    this.el = article;
    this.bionic = bionic;

    // Bionic reading is applied to the pages near the screen only, as they come
    // close: a long book stays light, and turning it on or off is instant.
    if (typeof IntersectionObserver !== 'undefined') {
      const bySection = new Map(this.sections.map((s) => [s.el as Element, s]));
      this.io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          const sec = bySection.get(e.target);
          if (sec) {
            sec.near = e.isIntersecting;
            if (e.isIntersecting) this.loadPictures(sec);
          }
        }
        this.applyNear();
      }, { rootMargin: '150% 0px 150% 0px' });
      for (const sec of this.sections) this.io.observe(sec.el);
    }
  }

  get bionicOn(): boolean {
    return this.bionic;
  }

  private quiet = new Set<number>();

  /** Shows the paragraphs that are left out when reading aloud in grey. */
  setQuiet(paras: Set<number>) {
    for (const p of this.quiet) if (!paras.has(p)) this.paraEls[p]?.classList.remove('quiet');
    for (const p of paras) this.paraEls[p]?.classList.add('quiet');
    this.quiet = new Set(paras);
  }

  private hidden = new Set<number>();

  /** Takes paragraphs out of the text view altogether (page numbers, repeated headings). */
  setHidden(paras: Set<number>) {
    for (const p of this.hidden) if (!paras.has(p)) this.paraEls[p]?.classList.remove('gone');
    for (const p of paras) this.paraEls[p]?.classList.add('gone');
    this.hidden = new Set(paras);
  }

  /** The first pages are ready before anything is shown, so the text does not change under the reader's eyes. */
  mounted() {
    for (const sec of this.sections.slice(0, 2)) this.loadPictures(sec);
    if (!this.bionic) return;
    for (const sec of this.sections.slice(0, 2)) if (!sec.bionic) this.convert(sec, true);
  }

  /** Puts the pictures of a page between its paragraphs, where they were printed. */
  private loadPictures(sec: Section) {
    const pics = this.pictures;
    if (!pics || sec.pics) return;
    sec.pics = true;
    pics.figures.forPage(sec.page).then((list) => {
      if (this.gone || list.length === 0) return;
      for (const f of list) this.place(sec, f, pics.tops);
    }).catch(() => {});
  }

  private place(sec: Section, f: Figure, tops: Map<number, number>) {
    const img = h('img', { src: f.url, alt: f.alt, width: f.pw, height: f.ph, decoding: 'async' });
    const mid = f.x + f.w / 2;
    const side = Math.abs(mid - f.pageW / 2) < f.pageW * 0.12 ? 'center' : mid < f.pageW / 2 ? 'left' : 'right';
    const fig = h('figure', { class: `pic pic-${side}`, 'data-page': sec.page }, img);
    fig.style.width = `${Math.max(8, Math.min(100, (f.w / f.pageW) * 100))}%`;
    // before the first paragraph that starts at or below the top of the picture
    let before: HTMLElement | null = null;
    if (f.w >= f.pageW * 0.95 && f.h >= f.pageW * 1.1) before = this.paraEls[sec.firstPara] ?? null; // a whole page: first
    else {
      for (let p = sec.firstPara; p <= sec.lastPara; p++) {
        const top = tops.get(p);
        if (top !== undefined && top >= f.y - 2) { before = this.paraEls[p] ?? null; break; }
      }
    }
    // pictures come in top-to-bottom order, so each one lands after the ones before it
    if (before) before.before(fig);
    else sec.el.append(fig);
  }

  private gone = false;

  /** Turns bionic reading (bold word starts) on or off. */
  setBionic(on: boolean) {
    if (on === this.bionic) return;
    this.bionic = on;
    const changed: Section[] = [];
    for (const sec of this.sections) {
      if (sec.bionic !== (on && sec.near)) {
        this.convert(sec, on && sec.near);
        changed.push(sec);
      }
    }
    this.repaint(changed);
  }

  /** Rewrites the sentences of one page with or without bold word starts. The text itself stays the same. */
  private convert(sec: Section, on: boolean) {
    const { sentences } = this.model;
    for (let i = sec.first; i <= sec.last; i++) {
      const el = this.sentenceEls[i];
      if (!el) continue;
      const text = sentences[i].text;
      if (!on) {
        el.textContent = text;
        continue;
      }
      const frag = document.createDocumentFragment();
      for (const [piece, bold] of bionicPieces(text)) {
        if (bold) {
          const b = document.createElement('b');
          b.textContent = piece;
          frag.append(b);
        } else frag.append(piece);
      }
      el.replaceChildren(frag);
    }
    sec.bionic = on;
  }

  /** Brings the pages near the screen in line with the bionic setting. */
  private applyNear() {
    if (!this.bionic) return;
    const sel = window.getSelection();
    const selecting = !!sel && !sel.isCollapsed && sel.rangeCount > 0;
    const changed: Section[] = [];
    let waiting = false;
    for (const sec of this.sections) {
      if (!sec.near || sec.bionic) continue;
      // Never rewrite text the reader is selecting right now: try again a little later.
      if (selecting && sel!.containsNode(sec.el, true)) {
        waiting = true;
        continue;
      }
      this.convert(sec, true);
      changed.push(sec);
    }
    this.repaint(changed);
    if (waiting && !this.retry) {
      this.retry = setTimeout(() => {
        this.retry = null;
        this.applyNear();
      }, 1500);
    }
  }

  /** Makes sure the page holding a sentence (and its neighbours) is ready before scrolling to it. */
  private prepare(sentence: number) {
    if (!this.bionic) return;
    const secs = this.sections;
    let lo = 0;
    let hi = secs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (secs[mid].last < sentence) lo = mid + 1;
      else hi = mid;
    }
    const changed: Section[] = [];
    for (const sec of [secs[lo - 1], secs[lo], secs[lo + 1]]) {
      if (sec && !sec.bionic) {
        this.convert(sec, true);
        changed.push(sec);
      }
    }
    this.repaint(changed);
  }

  /** Rewriting text drops the marks painted on it: paint them again. */
  private repaint(changed: Section[]) {
    if (changed.length === 0) return;
    const inChanged = (p: number) => changed.some((s) => p >= s.firstPara && p <= s.lastPara);
    if (this.annList.some((a) => a.ranges.some((r) => inChanged(r.p)))) this.setAnnotations(this.annList);
    if (this.findHits?.some((r) => inChanged(r.p))) {
      const hits = this.findHits;
      this.findHits = null;
      this.setSearch(hits, this.findCurrent);
    }
    if (this.preview?.ranges.some((r) => inChanged(r.p))) this.setPreview(this.preview);
    const w = this.word;
    if (w && changed.some((s) => w.i >= s.first && w.i <= s.last)) this.setActiveWord(w.i, w.start, w.end);
  }

  setActiveSentence(i: number | null) {
    const el = i === null ? null : this.sentenceEls[i] ?? null;
    if (this.active === el) return;
    this.active?.classList.remove('active');
    el?.classList.add('active');
    this.active = el;
    this.clearWord();
  }

  private word: { i: number; start: number; end: number } | null = null;

  setActiveWord(i: number, start: number, end: number) {
    const el = this.sentenceEls[i];
    if (!el) return;
    this.word = { i, start, end };
    const r = rangeForOffsets(el, start, end);
    paintHighlight('tts-word', r ? [r] : [], 5);
  }

  clearWord() {
    this.word = null;
    paintHighlight('tts-word', []);
  }

  sentenceRect(i: number): DOMRect | null {
    return this.sentenceEls[i]?.getBoundingClientRect() ?? null;
  }

  scrollToSentence(i: number, behavior: ScrollBehavior) {
    const el = this.sentenceEls[i];
    if (!el) return;
    this.prepare(i);
    this.scrollToRect(el.getBoundingClientRect(), behavior);
  }

  scrollToRange(r: TextRange, behavior: ScrollBehavior) {
    const pe = this.paraEls[r.p];
    if (!pe) return;
    const para = this.model.paras[r.p];
    if (para) this.prepare(para.firstSentence);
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

  private annList: Annotation[] = [];

  /** Drawings and sticky notes belong to the real pages and are not shown here. */
  setAnnotations(list: Annotation[]) {
    this.annList = list;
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

  private preview: MarkPreview | null = null;

  setPreview(p: MarkPreview | null) {
    this.preview = p;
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
    const sec = this.sections.find((s) => s.page === page);
    if (sec) this.prepare(sec.first);
    if (section) window.scrollTo({ top: Math.max(0, window.scrollY + section.getBoundingClientRect().top - 84), behavior });
  }

  private findHits: TextRange[] | null = null;
  private findRanges: (Range | null)[] = [];
  private findCurrent = -1;

  setSearch(hits: TextRange[], current: number) {
    this.findCurrent = current;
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
    this.gone = true;
    this.io?.disconnect();
    if (this.retry) clearTimeout(this.retry);
    this.clearWord();
    this.setPreview(null);
    for (const name of this.painted) paintHighlight(name, []);
    paintHighlight('hl-note', []);
    paintHighlight('find', []);
    paintHighlight('find-cur', []);
    this.el.remove();
  }
}

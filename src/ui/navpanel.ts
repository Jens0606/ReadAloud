// "Go to" side panel: a page-number box, the chapter list, the reader's
// bookmarks and the results of a search.
import type { Chapter } from '../chapters';
import type { Bookmark, TextRange } from '../types';
import { h, icon } from './dom';

export type NavTab = 'chapters' | 'bookmarks' | 'search';

export interface Snippet {
  pre: string;
  match: string;
  post: string;
  page: number;
}

interface Options {
  pageCount: number;
  onPage(page: number): void;
  onChapter(c: Chapter): void;
  onBookmark(b: Bookmark): void;
  onAddBookmark(): void;
  onRenameBookmark(b: Bookmark): void;
  onDeleteBookmark(b: Bookmark): void;
  onHit(index: number): void;
  onOpenSearch(): void;
  onBack(): void;
  onTab(tab: NavTab): void;
  onClose(): void;
}

const TAB_LABEL: Record<NavTab, string> = { chapters: 'Chapters', bookmarks: 'Bookmarks', search: 'Search' };
/** How many search results are listed at first (the rest come with "Show more"). */
const RESULTS_STEP = 150;

export class NavPanel {
  readonly el: HTMLElement;
  tab: NavTab = 'chapters';
  private pageInput: HTMLInputElement;
  private backBtn: HTMLButtonElement;
  private tabBtns = {} as Record<NavTab, HTMLButtonElement>;
  private listEl: HTMLElement;
  private chapters: Chapter[] | null = null;
  private currentChapter = -1;
  private bookmarks: Bookmark[] = [];
  private search: { query: string; hits: TextRange[]; more: boolean; snippet: (i: number) => Snippet } | null = null;
  private currentHit = -1;
  private shownHits = RESULTS_STEP;

  constructor(private o: Options) {
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close the Go to panel' }, icon('close'));
    close.onclick = () => o.onClose();

    this.pageInput = h('input', {
      type: 'number', class: 'text-input nav-page-input', min: 1, max: o.pageCount, step: 1, inputmode: 'numeric',
      'aria-label': 'Page number', enterkeyhint: 'go',
    });
    const go = h('button', { class: 'btn primary', type: 'submit' }, 'Go');
    // The form checks the number itself: a page past the end goes to the last page.
    const form = h('form', { class: 'nav-page', novalidate: true }, h('span', {}, 'Page'), this.pageInput, h('span', { class: 'nav-of' }, `of ${o.pageCount}`), go);
    form.onsubmit = (e) => {
      e.preventDefault();
      const n = Math.round(Number(this.pageInput.value));
      if (!this.pageInput.value || !Number.isFinite(n)) return this.pageInput.focus();
      this.pageInput.blur();
      o.onPage(Math.max(1, Math.min(o.pageCount, n)));
      this.pageInput.value = '';
    };

    this.backBtn = h('button', { class: 'nav-back', type: 'button', hidden: true });
    this.backBtn.onclick = () => o.onBack();

    const tabs = h('div', { class: 'nav-tabs', role: 'tablist' });
    for (const t of ['chapters', 'bookmarks', 'search'] as NavTab[]) {
      const b = h('button', { class: 'nav-tab', type: 'button', role: 'tab', 'aria-selected': 'false', 'data-tab': t }, TAB_LABEL[t]);
      b.onclick = () => { this.setTab(t); o.onTab(t); };
      this.tabBtns[t] = b;
      tabs.append(b);
    }
    this.listEl = h('div', { class: 'notes-list nav-list', role: 'tabpanel' });

    this.el = h('aside', { class: 'side nav', 'aria-label': 'Go to' },
      h('div', { class: 'notes-head' }, h('h2', {}, 'Go to'), close),
      form,
      this.backBtn,
      tabs,
      this.listEl,
    );
    this.setTab('chapters');
  }

  setTab(tab: NavTab) {
    this.tab = tab;
    for (const [t, b] of Object.entries(this.tabBtns)) b.setAttribute('aria-selected', String(t === tab));
    this.render();
  }

  /** The page on screen now is offered in the page box. */
  setPage(page: number) {
    this.pageInput.placeholder = String(page);
  }

  /** Offers a way back after a jump (null hides it). */
  setBack(label: string | null) {
    this.backBtn.hidden = !label;
    this.backBtn.replaceChildren(icon('return'), label ?? '');
  }

  /** null while the chapters are still being looked for. */
  setChapters(list: Chapter[] | null) {
    this.chapters = list;
    if (this.tab === 'chapters') this.render();
  }

  setCurrentChapter(i: number) {
    if (i === this.currentChapter) return;
    this.currentChapter = i;
    if (this.tab !== 'chapters') return;
    this.listEl.querySelector('[aria-current]')?.removeAttribute('aria-current');
    this.listEl.querySelector(`[data-i="${i}"]`)?.setAttribute('aria-current', 'true');
  }

  setBookmarks(list: Bookmark[]) {
    this.bookmarks = list;
    this.tabBtns.bookmarks.textContent = list.length ? `Bookmarks (${list.length})` : 'Bookmarks';
    if (this.tab === 'bookmarks') this.render();
  }

  setResults(r: { query: string; hits: TextRange[]; more: boolean; snippet: (i: number) => Snippet } | null, current = -1) {
    this.search = r;
    this.currentHit = current;
    this.shownHits = Math.max(RESULTS_STEP, Math.ceil((current + 1) / RESULTS_STEP) * RESULTS_STEP);
    this.tabBtns.search.textContent = r?.query ? `Search (${r.hits.length}${r.more ? '+' : ''})` : 'Search';
    if (this.tab === 'search') this.render();
  }

  setCurrentHit(i: number) {
    this.currentHit = i;
    if (this.tab !== 'search') return;
    if (i >= this.shownHits) {
      this.shownHits = Math.ceil((i + 1) / RESULTS_STEP) * RESULTS_STEP;
      return this.render();
    }
    this.listEl.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const el = this.listEl.querySelector(`[data-i="${i}"]`);
    el?.setAttribute('aria-current', 'true');
    el?.scrollIntoView({ block: 'nearest' });
  }

  private render() {
    const frag = document.createDocumentFragment();
    if (this.tab === 'chapters') this.renderChapters(frag);
    else if (this.tab === 'bookmarks') this.renderBookmarks(frag);
    else this.renderSearch(frag);
    this.listEl.replaceChildren(frag);
    this.listEl.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  private empty(iconName: string, title: string, ...lines: string[]): HTMLElement {
    return h('div', { class: 'notes-empty' }, icon(iconName), h('p', {}, h('strong', {}, title)), ...lines.map((l) => h('p', {}, l)));
  }

  private renderChapters(frag: DocumentFragment) {
    if (!this.chapters) {
      frag.append(h('div', { class: 'notes-empty' }, h('p', {}, 'Looking for chapters…')));
      return;
    }
    if (this.chapters.length === 0) {
      frag.append(this.empty('contents', 'No chapters found',
        'This document does not have a chapter list.',
        'Use the page box above, or add your own bookmarks.'));
      return;
    }
    this.chapters.forEach((c, i) => {
      const b = h('button', { class: `nav-item lvl-${c.level}`, type: 'button', 'data-i': i },
        h('span', { class: 'nav-title' }, c.title), h('span', { class: 'nav-pg' }, String(c.page)));
      if (i === this.currentChapter) b.setAttribute('aria-current', 'true');
      b.onclick = () => this.o.onChapter(c);
      frag.append(b);
    });
  }

  private renderBookmarks(frag: DocumentFragment) {
    const add = h('button', { class: 'btn nav-add', type: 'button' }, icon('bookmark'), 'Bookmark this page');
    add.onclick = () => this.o.onAddBookmark();
    frag.append(add);
    if (this.bookmarks.length === 0) {
      frag.append(this.empty('bookmark', 'No bookmarks yet',
        'Tap the ribbon at the top of the screen to mark the page you are on, so you can come back to it.'));
      return;
    }
    for (const b of this.bookmarks) {
      const main = h('button', { class: 'nav-item bm', type: 'button' },
        icon('bookmark'),
        h('span', { class: 'nav-title' }, b.name || b.quote || `Page ${b.page}`),
        h('span', { class: 'nav-pg' }, String(b.page)));
      main.onclick = () => this.o.onBookmark(b);
      const rename = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Name this bookmark' }, icon('edit'));
      rename.onclick = () => this.o.onRenameBookmark(b);
      const del = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove this bookmark' }, icon('trash'));
      del.onclick = () => this.o.onDeleteBookmark(b);
      frag.append(h('div', { class: 'nav-row' }, main, rename, del));
    }
  }

  private renderSearch(frag: DocumentFragment) {
    const s = this.search;
    if (!s || !s.query) {
      const open = h('button', { class: 'btn primary nav-add', type: 'button' }, icon('search'), 'Search this document');
      open.onclick = () => this.o.onOpenSearch();
      frag.append(open, this.empty('search', 'Find a word or a name',
        'Every place it appears is listed here, with the page it is on.'));
      return;
    }
    if (s.hits.length === 0) {
      frag.append(this.empty('search', 'Nothing found', `“${s.query}” does not appear in this document.`, 'Check the spelling, or try a shorter word.'));
      return;
    }
    const n = s.hits.length;
    frag.append(h('div', { class: 'nav-count' }, s.more ? `The first ${n} places for “${s.query}”` : `${n} place${n === 1 ? '' : 's'} for “${s.query}”`));
    const upto = Math.min(n, this.shownHits);
    for (let i = 0; i < upto; i++) {
      const sn = s.snippet(i);
      const b = h('button', { class: 'nav-item hit', type: 'button', 'data-i': i },
        h('span', { class: 'nav-title' }, sn.pre, h('mark', {}, sn.match), sn.post), h('span', { class: 'nav-pg' }, String(sn.page)));
      if (i === this.currentHit) b.setAttribute('aria-current', 'true');
      b.onclick = () => this.o.onHit(i);
      frag.append(b);
    }
    if (upto < n) {
      const more = h('button', { class: 'btn nav-add', type: 'button' }, `Show more (${n - upto} left)`);
      more.onclick = () => { this.shownHits += RESULTS_STEP; this.render(); };
      frag.append(more);
    }
  }
}

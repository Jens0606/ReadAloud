import { getDoc, getFile, getText, updateDoc } from '../db';
import { newId } from '../annotations';
import { chapterAt, detectChapters, detectHeadings, firstSentenceOfPage, headingChapters, mainChapters, outlineChapters, type Chapter } from '../chapters';
import { Finder } from '../search';
import { exportHighlightedPdf, ProtectedPdfError } from '../export-pdf';
import { openPdf } from '../extract';
import { saveFile, shareFile } from '../files';
import { Geometry } from '../geometry';
import { reextract } from '../importer';
import { GEOMETRY_VERSION, sourceOf, type Annotation, type Bookmark, type DocText, type TextRange } from '../types';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Annotator } from './annotate';
import { NotesPanel } from './notes';
import type { SummaryChoice } from './summary-dialog';
import { NavPanel, type NavTab } from './navpanel';
import { FindBar } from './findbar';
import { LookPanel, type LookState } from './lookpanel';
import { enterFullScreen, leaveFullScreen } from '../screen';
import { promptDialog } from './dialogs';
import { ToolPanel } from './toolpanel';
import { PageView } from './pageview';
import { TextView, type Pictures } from './textview';
import type { DocView } from './view';
import { onSettings, settings, speechRules, updateSettings, type Settings, type Tool } from '../settings';
import { classify, Spoken } from '../spoken';
import { MediaControls, type MediaAction } from '../media';
import { pronounceDialog } from './pronounce';
import { openPopover } from './sheet';
import { Narrator, type NarratorEvents, type NarratorLike } from '../speech';
import { isInstalled } from '../tts/builtin';
import { PiperNarrator } from '../tts/piper-narrator';
import type { EngineKind } from '../settings';
import { voiceSetupDialog } from './voice-setup';
import { NativeNarrator } from '../tts/native-narrator';
import { isApp } from '../platform';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { buildModel, type TextModel } from '../textmodel';
import type { DocMeta } from '../types';
import { loadVoices, pickVoice, speechSupported } from '../voices';
import { h, icon, toast } from './dom';
import { ambient } from '../music/ambient';
import { openSound } from './sound';
import { Figures, paragraphTops } from '../figures';
import { openSettings, openSpeed, formatRate, type ReaderControls } from './reader-settings';

export type Dispose = () => void;

const PEN = isApp ? 'the S Pen' : 'a pen or the mouse';
/** A short reminder shown when a tool is switched on. */
const TOOL_HINT: Record<Tool, string> = {
  hand: 'Reading. Tap a sentence to listen from there, or to colour it.',
  highlight: `Highlighter on. Drag ${PEN} across the words. Tap the highlighter again to change its colour.`,
  underline: `Underline on. Drag ${PEN} across the words.`,
  strike: `Strike-through on. Drag ${PEN} across the words.`,
  pen: `Pen on. Draw anywhere on the page with ${PEN}.`,
  note: 'Tap the page where the sticky note should go.',
  eraser: 'Eraser on. Tap a mark, or rub over it, to remove it.',
};

export async function renderReader(root: HTMLElement, id: string): Promise<Dispose> {
  let [meta, text] = await Promise.all([getDoc(id), getText(id)]);
  if (!meta || !text) {
    root.replaceChildren(
      h('main', { class: 'empty' }, h('h2', {}, 'Document not found'), h('a', { href: '#/', class: 'btn' }, 'Back to library')),
    );
    return () => {};
  }
  await updateDoc(id, { lastOpenedAt: Date.now() });

  // Documents added before page view existed are read once more to record
  // where the text sits on each page. The text itself stays the same.
  if ((text.geom ?? 0) < GEOMETRY_VERSION) {
    const msg = h('p', {}, 'Getting this document ready for page view (one time)…');
    const bar = h('div', { class: 'progress-fill', style: 'width:0%' });
    const back = h('button', { class: 'btn', type: 'button', style: 'margin-top:16px', onclick: () => { location.hash = ''; } }, 'Back to library');
    root.replaceChildren(h('main', { class: 'empty' }, icon('book'), h('h2', {}, meta.title), msg, h('div', { class: 'progress big', style: 'max-width:420px;margin:16px auto' }, bar), back));
    try {
      await reextract(id, (p) => {
        msg.textContent = p.message;
        bar.style.width = `${Math.round(((p.page - 1 + (p.pageProgress ?? 1)) / p.total) * 100)}%`;
      }, () => {});
      [meta, text] = await Promise.all([getDoc(id), getText(id)]);
    } catch (e) {
      console.warn('[reader] could not add page positions', e);
    }
    if (!meta || !text || !location.hash.includes(id)) return () => {};
  }
  const model = buildModel(text);
  return new ReaderView(root, meta, text, model).dispose;
}

class ReaderView implements ReaderControls {
  device: Narrator;
  builtin: PiperNarrator;
  native: NativeNarrator | null = null;
  narrator: NarratorLike;
  private view: DocView | null = null;
  private main!: HTMLElement;
  private geo: Geometry;
  private pdf: PDFDocumentProxy | null = null;
  private pdfLoading: Promise<PDFDocumentProxy | null> | null = null;
  private annotator: Annotator;
  private notes: NotesPanel;
  private tools!: ToolPanel;
  private nav: NavPanel;
  private find: FindBar;
  private look: LookPanel;
  /** Bionic reading for this document (text view). */
  private bionic: boolean;
  private lookBtn!: HTMLButtonElement;
  private topbar!: HTMLElement;
  private fullPlay!: HTMLButtonElement;
  private fullWhere!: HTMLElement;
  private finder: Finder;
  private hits: TextRange[] = [];
  private hitsMore = false;
  private hitIndex = -1;
  private chapters: Chapter[] | null = null;
  private chaptersLoading: Promise<Chapter[]> | null = null;
  /** Where the reader was before the last jump, so they can go back. */
  private before: { sentence: number; y: number; view: DocView } | null = null;
  private whereTimer: ReturnType<typeof setTimeout> | null = null;
  private navBtn!: HTMLButtonElement;
  private findBtn!: HTMLButtonElement;
  private bookmarkBtn!: HTMLButtonElement;
  private toolsBtn!: HTMLButtonElement;
  private notesBtn!: HTMLButtonElement;
  private viewBtn!: HTMLButtonElement;
  private playerRO: ResizeObserver | null = null;
  private playBtn!: HTMLButtonElement;
  private slider!: HTMLInputElement;
  private status!: HTMLElement;
  private speedBtn!: HTMLButtonElement;
  private followBtn!: HTMLButtonElement;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private touching = false;
  private touchTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private cleanups: (() => void)[] = [];
  private disposed = false;
  /** What the voice says: the text without the parts that are left out, with pronunciation fixes. */
  private spoken: Spoken;
  private rulesKey: string;
  private media: MediaControls;
  /** Sleep timer: when reading stops (a time, or the sentence the next chapter starts with). */
  private sleep: { until: number | null; chapterEnd: number | null } | null = null;
  private sleepDue = 0;
  private sleepTick: ReturnType<typeof setInterval> | null = null;
  private sleepBtn!: HTMLButtonElement;
  private musicBtn!: HTMLButtonElement;
  private figures: Figures | null = null;
  private tops: Map<number, number> | null = null;
  private unsubAmbient: (() => void) | null = null;
  private unsubVolume: (() => void) | null = null;

  constructor(private root: HTMLElement, private meta: DocMeta, private text: DocText, private model: TextModel) {
    this.geo = new Geometry(text, model);
    this.bionic = meta.bionic ?? true;
    this.rulesKey = JSON.stringify(speechRules());
    this.spoken = new Spoken(model, classify(text, model), speechRules());
    this.media = new MediaControls((a) => this.onMedia(a));
    const ev: NarratorEvents = {
      onSentence: (i) => this.showSentence(i),
      onWord: (i, a, b) => this.showWord(i, a, b),
      onState: (p) => this.showState(p),
      onFinished: () => toast('Finished reading 🎉'),
      onError: (m) => this.showProblem(m),
      onFallback: (mode) =>
        toast(mode === 'lang'
          ? 'Your chosen voice did not work, so ReadAloud is trying your tablet’s default voice for this language.'
          : 'Trying your tablet’s default voice instead.', 6000),
      onBuffering: (busy, msg) => this.showBuffering(busy, msg),
      onSlow: () => toast(this.narrator.rate > 1
        ? 'Your tablet is preparing speech slower than this reading speed. Try a lower speed, or a Light voice in ⚙ Settings.'
        : 'Your tablet is preparing speech slower than it is read, so there are pauses. A Light voice (⚙ Settings) will be smoother.', 9000),
    };
    this.device = new Narrator(this.spoken, ev);
    this.builtin = new PiperNarrator(this.spoken, ev, meta.id);
    this.builtin.voiceId = settings().builtinVoice;
    if (isApp) {
      this.native = new NativeNarrator(this.spoken, ev);
      this.native.voiceName = settings().nativeVoice;
    }
    const start = Math.min(meta.position, Math.max(0, model.sentences.length - 1));
    const applyVolume = () => {
      for (const n of [this.device, this.builtin, this.native]) if (n) n.volume = settings().voiceVolume;
    };
    applyVolume();
    this.unsubVolume = onSettings(applyVolume);
    for (const n of [this.device, this.builtin, this.native]) {
      if (!n) continue;
      n.rate = settings().rate;
      n.index = start;
    }
    this.narrator = this.narratorFor(settings().engine);

    this.build();
    this.annotator = new Annotator({
      docId: meta.id,
      model,
      host: root,
      onReadFrom: (i) => this.readFrom(i),
      onPronounce: (word, i) => this.pronounce(word, i),
      onChange: (list) => this.onAnnotations(list),
      onHistory: (u, r) => this.tools.setHistory(u, r),
      onTool: (t) => this.chooseTool(t, true),
    });
    this.tools = new ToolPanel({
      host: root,
      textOnly: !this.isPdf,
      onTool: (t) => this.chooseTool(t),
      onUndo: () => this.annotator.undo(),
      onRedo: () => this.annotator.redo(),
      onClose: () => this.toggleTools(false),
    });
    this.notes = new NotesPanel({
      onJump: (a) => this.jumpTo(a),
      onEditNote: (a) => this.annotator.commentDialog(a),
      onDelete: (...a) => {
        this.annotator.remove(...a);
        if (a.length > 1) toast('Drawing removed. Tap undo in the tool panel to bring it back.', 4000);
      },
      onExportPdf: (mode) => this.exportPdf(mode),
      pdf: this.isPdf,
      onSummary: (choice, list) => this.exportSummary(choice, list),
      onClose: () => this.toggleNotes(false),
    });
    this.finder = new Finder(model);
    this.nav = new NavPanel({
      pageCount: meta.pageCount,
      onPage: (n) => this.jump(firstSentenceOfPage(model, n), `Page ${n}`, n),
      onChapter: (c) => this.jump(c.sentence, c.title, c.page),
      onBookmark: (b) => this.jump(b.sentence, `Bookmark on page ${b.page}`, b.page),
      onAddBookmark: () => this.toggleBookmark(true),
      onRenameBookmark: (b) => this.renameBookmark(b),
      onDeleteBookmark: (b) => this.removeBookmark(b),
      onHit: (i) => this.showHit(i, true),
      onOpenSearch: () => this.openFind(),
      onBack: () => this.goBack(),
      onTab: (t) => { if (t === 'chapters') this.loadChapters(); },
      onClose: () => this.toggleNav(false),
    });
    this.find = new FindBar({
      onQuery: (q) => this.runFind(q),
      onStep: (d) => this.stepFind(d),
      onList: () => this.toggleNav(true, 'search'),
      onClose: () => this.closeFind(),
    });
    this.look = new LookPanel({
      onLook: (patch) => this.changeLook(patch),
      onView: (kind) => { if (kind !== this.view?.kind) this.setView(kind); },
      onBionic: (on) => this.setBionic(on),
      onFullScreen: () => this.setImmersive(true),
      onClose: () => this.toggleLook(false),
    });
    this.nav.setBookmarks(this.bookmarks());
    // A change to what is left out, or a pronunciation fix, takes effect at once.
    let meanings = settings().colorMeanings;
    this.cleanups.push(onSettings((s) => {
      // Colours were given other meanings (possibly from the tool panel): the notes list shows them.
      if (s.colorMeanings !== meanings) {
        meanings = s.colorMeanings;
        this.notes.refresh();
      }
      this.applyPageNumbers();
      const now = JSON.stringify(speechRules());
      if (now === this.rulesKey) return;
      this.rulesKey = now;
      this.spoken.setRules(speechRules());
      this.speechChanged();
    }));
    root.append(this.notes.el, this.nav.el, this.look.el, this.find.el);
    this.toggleNotes(settings().notesOpen && window.innerWidth >= 1100, false);
    this.bindEvents();
    this.initVoice();
    this.updateStatus();

    // Each document remembers how it was last shown; one that has not been
    // opened in this version yet is shown like the last document was.
    this.setView(this.canShowPages() ? meta.view ?? settings().view : 'text', false).then(() => {
      if (this.disposed) return;
      this.toggleTools(settings().toolsOpen, false);
      this.annotator.load().catch((e) => console.warn('[reader] could not load highlights', e));
      if (meta.position > 0) toast(`Resuming on page ${this.pageOf(this.narrator.index)}`);
      else if (meta.lastOpenedAt === null && this.view?.kind === 'text' && this.bionic && settings().lookHints < 3 && this.canShowPages()) {
        // A new document: say why it does not look like the PDF, and how to change that.
        toast('Shown as text with bionic reading (bold word starts). Tap Aa at the top to change the look or to see the real pages.', 9000, 'look');
        updateSettings({ lookHints: settings().lookHints + 1 });
      }
    });
  }

  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.savePosition(true);
    this.device.destroy();
    this.builtin.destroy();
    this.native?.destroy();
    this.media.stop();
    this.figures?.destroy();
    this.unsubAmbient?.();
    this.unsubVolume?.();
    if (this.sleepTick) clearInterval(this.sleepTick);
    this.releaseWakeLock();
    this.annotator.destroy();
    this.tools.destroy();
    this.view?.destroy();
    this.view = null;
    this.playerRO?.disconnect();
    document.body.style.removeProperty('--toast-bottom');
    this.cleanups.forEach((c) => c());
    if (this.whereTimer) clearTimeout(this.whereTimer);
    if (this.root.classList.contains('immersive')) leaveFullScreen();
    this.root.classList.remove('notes-open', 'nav-open', 'look-open', 'immersive', 'tools-open', 'view-pages', 'view-text', 'is-playing');
    const pdf = this.pdf;
    this.pdf = null;
    pdf?.destroy().catch(() => {});
  };

  // ---------- views (real PDF pages / reflowed text) ----------

  /** Only a PDF has pages of its own; Word files, e-books, articles and text are shown as text. */
  private get isPdf(): boolean {
    return sourceOf(this.meta) === 'pdf';
  }

  /** Page view needs the stored text positions (and the PDF itself). */
  private canShowPages(): boolean {
    return this.isPdf && (this.text.geom ?? 0) >= GEOMETRY_VERSION && this.text.pages.every((p) => p.w && p.h);
  }

  private ensurePdf(): Promise<PDFDocumentProxy | null> {
    if (this.pdf) return Promise.resolve(this.pdf);
    if (!this.pdfLoading) {
      this.pdfLoading = (async () => {
        try {
          const file = await getFile(this.meta.id);
          if (!file) return null;
          const pdf = await openPdf(await file.blob.arrayBuffer());
          if (this.disposed) {
            pdf.destroy().catch(() => {});
            return null;
          }
          this.pdf = pdf;
          return pdf;
        } catch (e) {
          console.warn('[reader] could not open the PDF', e);
          return null;
        } finally {
          this.pdfLoading = null;
        }
      })();
    }
    return this.pdfLoading;
  }

  async setView(kind: 'pages' | 'text', remember = true): Promise<void> {
    let next: DocView | null = null;
    if (kind === 'pages' && this.canShowPages()) {
      const pdf = await this.ensurePdf();
      if (this.disposed) return;
      if (pdf) {
        try {
          next = new PageView(pdf, this.text, this.model, this.geo, settings().pageZoom, (z) => updateSettings({ pageZoom: z }));
        } catch (e) {
          console.warn('[reader] page view failed', e);
        }
      }
      if (!next) toast('The pages of this PDF could not be shown, so the text view is used instead.', 6000);
    }
    if (!next) {
      kind = 'text';
      let pictures: Pictures | undefined;
      if (this.canShowPages()) {
        this.figures ??= new Figures(() => this.ensurePdf(), this.text);
        pictures = { figures: this.figures, tops: (this.tops ??= paragraphTops(this.text, this.model)) };
      }
      next = new TextView(this.model, this.bionic, new Map(this.text.headings ?? this.pdfHeadings()), pictures);
    }
    this.annotator?.detach();
    this.view?.destroy();
    this.view = next;
    this.main.querySelector('.notice')?.toggleAttribute('hidden', kind !== 'text');
    this.root.classList.toggle('view-pages', kind === 'pages');
    this.root.classList.toggle('view-text', kind === 'text');
    this.main.append(next.el);
    try {
      next.mounted?.();
    } catch (e) {
      console.warn('[reader] page view failed to start', e);
      if (kind === 'pages') {
        next.destroy();
        this.view = null;
        toast('The pages of this PDF could not be shown, so the text view is used instead.', 6000);
        return this.setView('text', false);
      }
    }
    if (remember) {
      updateSettings({ view: kind });
      this.rememberDoc({ view: kind });
    }
    this.look.setState(this.lookState());
    this.viewBtn.replaceChildren(icon(kind === 'pages' ? 'text' : 'pages'));
    this.viewBtn.setAttribute('aria-label', kind === 'pages' ? 'Switch to text view' : 'Switch to page view');
    this.viewBtn.title = kind === 'pages' ? 'Text view' : 'Page view';
    this.annotator.attach(next);
    // Drawing and sticky notes go on the real pages only.
    if (kind === 'text' && (this.annotator.tool === 'pen' || this.annotator.tool === 'note')) this.chooseTool('hand', true);
    next.setAnnotations(this.annotator.list);
    next.setBookmarks(this.bookmarks().map((b) => b.page));
    next.setSearch(this.hits, this.hitIndex);
    next.setQuiet?.(this.spoken.quietParas());
    this.applyPageNumbers();
    next.setActiveSentence(this.narrator.index);
    // Wait a frame so sizes are known, then go to the reading position
    // (a document that has not been started opens at the very top: the cover).
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    if (this.view !== next) return;
    if (this.narrator.index === 0) window.scrollTo(0, 0);
    else next.scrollToSentence(this.narrator.index, 'instant' as ScrollBehavior);
    this.updateWhere();
  }

  // ---------- highlights & notes ----------

  private onAnnotations(list: Annotation[]) {
    this.view?.setAnnotations(list);
    this.notes.render(list);
    // Pen strokes count once per page they are on.
    const inkPages = new Set(list.filter((a) => a.kind === 'ink').map((a) => a.page));
    const count = list.filter((a) => a.kind !== 'ink').length + inkPages.size;
    const badge = this.notesBtn.querySelector('.count');
    if (badge) {
      badge.textContent = count ? String(count) : '';
      badge.toggleAttribute('hidden', count === 0);
    }
  }

  private toggleNotes(open?: boolean, remember = true) {
    const on = open ?? !this.root.classList.contains('notes-open');
    if (on) {
      this.toggleNav(false);
      this.toggleLook(false);
    }
    this.root.classList.toggle('notes-open', on);
    this.notesBtn.setAttribute('aria-pressed', String(on));
    if (remember) updateSettings({ notesOpen: on });
  }

  /** Shows or hides the floating tool panel. Hidden means nothing marks: plain reading. */
  private toggleTools(open?: boolean, remember = true) {
    const on = open ?? !this.tools.isOpen;
    this.tools.setOpen(on);
    this.root.classList.toggle('tools-open', on);
    this.toolsBtn.setAttribute('aria-pressed', String(on));
    if (remember) updateSettings({ toolsOpen: on });
    this.chooseTool(on ? settings().tool : 'hand', true, on);
  }

  /** Switches the marking tool on (from the panel, or by the app itself when `quiet`). */
  private chooseTool(tool: Tool, quiet = false, remember = true) {
    if ((tool === 'pen' || tool === 'note') && this.view?.kind !== 'pages') {
      if (quiet || !this.canShowPages()) {
        if (!quiet) toast('Drawing and sticky notes need the page view, which this document does not have.', 5000, 'tool');
        tool = 'hand';
      } else {
        toast('Switched to the page view: drawing and sticky notes go on the real pages.', 5000, 'tool');
        this.setView('pages').then(() => this.chooseTool(tool, true));
        return;
      }
    }
    this.annotator.setTool(tool);
    this.tools.setTool(tool);
    if (remember) updateSettings({ tool });
    // Each tool explains itself the first few times it is picked.
    const seen = settings().toolHints[tool] ?? 0;
    if (!quiet && seen < 3) {
      toast(TOOL_HINT[tool], 3600, 'tool');
      updateSettings({ toolHints: { ...settings().toolHints, [tool]: seen + 1 } });
    }
  }

  private jumpTo(a: Annotation) {
    if (!this.view) return;
    const r = a.ranges[0];
    if (r) this.view.scrollToRange(r, 'smooth');
    else this.view.scrollToPage(a.page, a.at?.y ?? a.stroke?.pts[1] ?? null, 'smooth');
    if (window.innerWidth < 1100) this.toggleNotes(false, false);
  }

  // ---------- getting around: chapters, pages, bookmarks, search ----------

  private bookmarks(): Bookmark[] {
    return this.meta.bookmarks ?? [];
  }

  /** The "Go to" panel shares its place with the notes panel. */
  private toggleNav(open?: boolean, tab?: NavTab) {
    const on = open ?? !this.root.classList.contains('nav-open');
    if (on) {
      this.toggleNotes(false, false);
      this.toggleLook(false);
    }
    this.root.classList.toggle('nav-open', on);
    this.navBtn.setAttribute('aria-pressed', String(on));
    if (!on) return;
    if (tab) this.nav.setTab(tab);
    if (this.nav.tab === 'chapters') this.loadChapters();
    this.updateWhere();
  }

  private foundHeadings: [number, number][] | null = null;
  /** The headings of a PDF, found from the size of its type (the text view shows them larger). */
  private pdfHeadings(): [number, number][] {
    if (!this.isPdf) return [];
    try {
      return (this.foundHeadings ??= detectHeadings(this.text, this.model));
    } catch (e) {
      console.warn('[reader] could not find the headings', e);
      return [];
    }
  }

  /** The PDF's own chapter list, or headings found in the text. Looked up once, when first needed. */
  private loadChapters(): Promise<Chapter[]> {
    if (this.chapters) return Promise.resolve(this.chapters);
    this.chaptersLoading ??= (async () => {
      let list: Chapter[] = [];
      if (!this.isPdf) list = headingChapters(this.text, this.model);
      else {
        try {
          const pdf = await this.ensurePdf();
          if (pdf) list = await outlineChapters(pdf, this.model);
        } catch (e) {
          console.warn('[reader] could not read the chapter list', e);
        }
      }
      if (list.length < 2) {
        const found = detectChapters(this.text, this.model);
        if (found.length > list.length) list = found;
      }
      this.chapters = list;
      if (!this.disposed) {
        this.nav.setChapters(list);
        this.updateWhere();
      }
      return list;
    })();
    return this.chaptersLoading;
  }

  /** The page that fills the middle of the screen, and the first sentence shown of it. */
  private here(): { sentence: number; page: number } {
    const top = this.topEdge();
    const bottom = window.innerHeight - (this.immersive ? 0 : 130);
    let sentence = this.view?.sentenceAtY(top + 24) ?? this.narrator.index;
    const page = this.view?.pageAtY((top + bottom) / 2) ?? this.pageOf(sentence);
    if (this.pageOf(sentence) < page) sentence = firstSentenceOfPage(this.model, page);
    return { sentence, page };
  }

  /** Keeps the bookmark button, the page box and the chapter list in step with what is on screen. */
  private updateWhere() {
    if (!this.view || this.disposed) return;
    const { sentence, page } = this.here();
    const marked = this.bookmarks().some((b) => b.page === page);
    this.bookmarkBtn.setAttribute('aria-pressed', String(marked));
    this.bookmarkBtn.setAttribute('aria-label', marked ? `Remove the bookmark from page ${page}` : `Bookmark page ${page}`);
    this.bookmarkBtn.title = marked ? 'Remove bookmark' : 'Bookmark this page';
    if (this.immersive) this.fullWhere.textContent = `Page ${page} of ${this.meta.pageCount}`;
    if (!this.root.classList.contains('nav-open')) return;
    this.nav.setPage(page);
    if (this.chapters) this.nav.setCurrentChapter(chapterAt(this.chapters, sentence));
  }

  /**
   * Goes to another place in the document. Listening moves there too (like
   * dragging the position bar), and the way back is offered.
   */
  private jump(sentence: number, label: string, page?: number) {
    const view = this.view;
    if (!view || this.model.sentences.length === 0) return;
    const from = this.narrator.index;
    this.before = { sentence: from, y: window.scrollY, view };
    this.narrator.seek(sentence);
    const at = this.narrator.index;
    if ((page !== undefined && this.pageOf(at) !== page) || !view.sentenceRect(at)) view.scrollToPage(page ?? this.pageOf(at), null, 'instant');
    else view.scrollToSentence(at, 'instant');
    this.nav.setBack(`Back to page ${this.pageOf(from)}`);
    if (window.innerWidth < 1100) this.toggleNav(false);
    toast(label.length > 70 ? label.slice(0, 68) + '…' : label, 6000, 'jump', { label: 'Go back', run: () => this.goBack() });
    this.updateWhere();
  }

  private goBack() {
    const b = this.before;
    if (!b || !this.view) return;
    this.before = null;
    this.nav.setBack(null);
    this.narrator.seek(b.sentence);
    if (b.view === this.view) window.scrollTo({ top: b.y, behavior: 'instant' as ScrollBehavior });
    else this.view.scrollToSentence(b.sentence, 'instant');
    toast(`Back on page ${this.pageOf(b.sentence)}`, 2500, 'jump');
    this.updateWhere();
  }

  private saveBookmarks(list: Bookmark[]) {
    list = [...list].sort((a, b) => a.page - b.page || a.sentence - b.sentence);
    this.meta = { ...this.meta, bookmarks: list };
    updateDoc(this.meta.id, { bookmarks: list });
    this.nav.setBookmarks(list);
    this.view?.setBookmarks(list.map((b) => b.page));
    this.updateWhere();
  }

  /** Adds a bookmark for the page on screen, or takes it away again (`addOnly`: never removes). */
  private toggleBookmark(addOnly = false) {
    const { sentence, page } = this.here();
    const list = this.bookmarks();
    const have = list.find((b) => b.page === page);
    if (have) {
      if (addOnly) return toast(`Page ${page} already has a bookmark.`, 3000, 'bm');
      return this.removeBookmark(have);
    }
    // The words at that spot help to recognise the bookmark later.
    const onPage = this.pageOf(sentence) === page && this.model.sentences[sentence];
    const words = onPage ? onPage.text.replace(/\s+/g, ' ').trim() : '';
    this.saveBookmarks([...list, {
      id: newId(), page, sentence: onPage ? sentence : firstSentenceOfPage(this.model, page), name: '',
      quote: words.length > 80 ? words.slice(0, 78).trimEnd() + '…' : words, createdAt: Date.now(),
    }]);
    toast(`Bookmark added on page ${page}.`, 3500, 'bm');
  }

  private removeBookmark(b: Bookmark) {
    this.saveBookmarks(this.bookmarks().filter((x) => x.id !== b.id));
    toast(`Bookmark removed from page ${b.page}.`, 6000, 'bm', {
      label: 'Undo',
      run: () => { if (!this.bookmarks().some((x) => x.id === b.id)) this.saveBookmarks([...this.bookmarks(), b]); },
    });
  }

  private async renameBookmark(b: Bookmark) {
    const name = await promptDialog('Name this bookmark', b.name || b.quote || `Page ${b.page}`);
    if (name === null || this.disposed) return;
    this.saveBookmarks(this.bookmarks().map((x) => (x.id === b.id ? { ...x, name: name.slice(0, 120) } : x)));
  }

  private openFind() {
    this.find.open();
    this.findBtn.setAttribute('aria-pressed', 'true');
  }

  private closeFind() {
    this.find.close();
    this.findBtn.setAttribute('aria-pressed', 'false');
    this.runFind('');
  }

  private runFind(query: string) {
    const q = query.replace(/\s+/g, ' ').trim();
    const { hits, more } = this.finder.find(q);
    // Start with the first place at or after what is on screen.
    let idx = -1;
    if (hits.length) {
      const top = this.model.sentences[this.view?.sentenceAtY(this.topEdge() + 12) ?? 0];
      idx = top ? hits.findIndex((x) => x.p > top.para || (x.p === top.para && x.e > top.start)) : 0;
      if (idx < 0) idx = 0;
    }
    this.hits = hits;
    this.hitsMore = more;
    this.hitIndex = idx;
    this.view?.setSearch(hits, idx);
    this.find.setCount(idx, hits.length, more);
    this.nav.setResults(q ? {
      query: q, hits, more,
      snippet: (i) => ({ ...this.finder.snippet(hits[i]), page: this.model.paras[hits[i].p].page }),
    } : null, idx);
    if (idx >= 0) this.view?.scrollToRange(hits[idx], 'instant');
  }

  private showHit(i: number, fromList = false) {
    const hit = this.hits[i];
    if (!hit || !this.view) return;
    this.hitIndex = i;
    this.view.setSearch(this.hits, i);
    this.view.scrollToRange(hit, 'instant');
    this.find.setCount(i, this.hits.length, this.hitsMore);
    this.nav.setCurrentHit(i);
    if (fromList && window.innerWidth < 1100) this.toggleNav(false);
  }

  private stepFind(dir: 1 | -1) {
    const n = this.hits.length;
    if (n) this.showHit((this.hitIndex + dir + n) % n);
  }

  // ---------- reading comfort: background, bionic reading, fonts, full screen ----------

  private get immersive(): boolean {
    return this.root.classList.contains('immersive');
  }

  /** Where the document starts on screen: just under the top bar (the very top in full screen). */
  private topEdge(): number {
    return this.immersive ? 0 : this.topbar.offsetHeight || 72;
  }

  private lookState(): LookState {
    return { view: this.view?.kind ?? 'pages', bionic: this.bionic, canShowPages: this.canShowPages(), isPdf: this.isPdf };
  }

  /** The "Reading comfort" panel shares its place with the notes and "Go to" panels. */
  private toggleLook(open?: boolean) {
    const on = open ?? !this.root.classList.contains('look-open');
    if (on) {
      this.toggleNotes(false, false);
      this.toggleNav(false);
      this.look.setState(this.lookState());
    }
    this.root.classList.toggle('look-open', on);
    this.lookBtn.setAttribute('aria-pressed', String(on));
  }

  /** Remembers something about this document (not about the app as a whole). */
  private rememberDoc(patch: Partial<DocMeta>) {
    this.meta = { ...this.meta, ...patch };
    updateDoc(this.meta.id, patch);
  }

  /**
   * Makes a change that moves the text around, and keeps the reader at the same
   * words. Returns a function that lines the text up once more (for a change
   * that finishes a moment later, like a font that has to load).
   */
  private keepPlace(change: () => void): () => void {
    const view = this.view;
    const i = view?.kind === 'text' && window.scrollY > 4 ? view.sentenceAtY(this.topEdge() + 8) : null;
    const before = i !== null && i !== undefined ? view!.sentenceRect(i)?.top : undefined;
    const align = () => {
      if (before === undefined || i === null || i === undefined || this.view !== view) return;
      const after = view!.sentenceRect(i)?.top;
      if (after !== undefined && Math.abs(after - before) > 1) window.scrollBy({ top: after - before, behavior: 'instant' as ScrollBehavior });
    };
    change();
    align();
    return align;
  }

  private changeLook(patch: Partial<Settings>) {
    const again = this.keepPlace(() => updateSettings(patch));
    this.look.sync();
    // A font that is used for the first time arrives a moment later and moves the lines again.
    if ('font' in patch && document.fonts) {
      const family = getComputedStyle(document.documentElement).getPropertyValue('--read-font').split(',')[0].trim();
      Promise.all([document.fonts.load(`400 1em ${family}`), document.fonts.load(`700 1em ${family}`)])
        .then(() => requestAnimationFrame(again))
        .catch(() => {});
    }
    // Fonts and spacing belong to the text view: show it, so the change can be seen.
    const forText = 'font' in patch || 'fontSize' in patch || 'lineHeight' in patch || 'textWidth' in patch;
    if (forText && this.view?.kind !== 'text') {
      toast('Fonts and spacing are for the text view, so the document is now shown as text.', 5000, 'look');
      this.setView('text');
    }
  }

  private setBionic(on: boolean) {
    this.bionic = on;
    this.rememberDoc({ bionic: on });
    if (this.view instanceof TextView) {
      const tv = this.view;
      this.keepPlace(() => tv.setBionic(on));
    } else if (on) {
      toast('Bionic reading is for the text view, so the document is now shown as text.', 5000, 'look');
      this.setView('text');
      return;
    }
    this.look.setState(this.lookState());
  }

  /** Full-screen reading: only the document, with one small bar to play, pause and come back. */
  private setImmersive(on: boolean) {
    if (on === this.immersive) return;
    if (on) {
      this.toggleLook(false);
      this.toggleNav(false);
      this.toggleNotes(false, false);
      if (this.find.isOpen) this.closeFind();
    }
    this.root.classList.toggle('immersive', on);
    if (on) {
      enterFullScreen();
      toast('Full screen. The small bar at the bottom brings everything back.', 4500, 'look');
    } else leaveFullScreen();
    this.tools.refit();
    this.updateWhere();
  }

  // ---------- listening: what is read, skipping, chapters, sleep timer ----------

  /** What is spoken changed (a rule, a pronunciation fix, or a part read after all). */
  private speechChanged() {
    for (const n of [this.device, this.builtin, this.native]) n?.refresh();
    this.view?.setQuiet?.(this.spoken.quietParas());
    this.applyPageNumbers();
    this.updateStatus();
  }

  /** Text view: page dividers, page numbers and repeated headings are shown only when asked for. */
  private applyPageNumbers() {
    const show = settings().showPageNumbers;
    this.root.classList.toggle('hide-pages', !show);
    this.view?.setHidden?.(show ? new Set() : this.spoken.runningParas());
  }

  /** "Read from here" on a sentence. A part that is normally left out is read when asked for like this. */
  private readFrom(i: number) {
    const why = this.spoken.reason(i);
    if (why) {
      this.spoken.force(i);
      this.speechChanged();
      toast(`This is ${why}, which is normally left out when reading aloud. It is read this time.`, 6000, 'skip');
    }
    this.narrator.seek(i);
    if (!this.narrator.playing) this.togglePlay();
  }

  /** Asks how a word should sound, then reads its sentence again so the change can be heard. */
  private async pronounce(word: string, sentence: number) {
    const did = await pronounceDialog(word);
    if (!did || this.disposed) return;
    toast(did === 'saved' ? 'Saved. Listen: this is how it sounds now.' : 'Removed. It is read as written again.', 4000, 'say');
    if (sentence >= 0) {
      this.narrator.seek(sentence);
      if (!this.narrator.playing) this.togglePlay();
    }
  }

  /** Jumps about this many seconds of listening forward (or back). */
  private skipTime(seconds: number) {
    const n = this.narrator;
    const sp = this.spoken;
    if (this.model.sentences.length === 0) return;
    // About 14 letters are spoken per second at normal speed.
    let to = sp.ahead(n.index, seconds * 14 * n.rate);
    if (seconds > 0) {
      if (to <= n.index) to = sp.next(n.index);
      else if (sp.silent(to)) to = sp.from(to);
      if (to < 0) return toast('This is the end of the document.', 2500, 'skip');
    } else {
      if (to >= n.index) to = sp.prev(n.index);
      else if (sp.silent(to)) to = sp.prev(to);
      if (to < 0) to = Math.max(0, sp.from(0));
    }
    n.seek(to);
    if (!n.playing || !settings().autoScroll) this.scrollToSentence(n.index, 'smooth');
  }

  /** Goes to the next or previous chapter (a document without chapters: the next or previous page). */
  private async stepChapter(dir: 1 | -1) {
    const list = mainChapters(await this.loadChapters());
    if (this.disposed) return;
    const i = this.narrator.index;
    if (list.length >= 2) {
      let target: Chapter | undefined;
      if (dir > 0) target = list.find((c) => c.sentence > i);
      else {
        const cur = chapterAt(list, i);
        // Well into a chapter, "previous" first goes back to its beginning.
        const into = cur >= 0 ? this.spoken.before(i) - this.spoken.before(list[cur].sentence) : 0;
        target = cur >= 0 && into > 14 * 4 * this.narrator.rate ? list[cur] : list[cur - 1];
      }
      if (!target) return toast(dir > 0 ? 'This is the last chapter.' : 'This is the first chapter.', 2500, 'jump');
      return this.jump(target.sentence, target.title, target.page);
    }
    const page = this.pageOf(i);
    const to = dir > 0 ? page + 1 : i > firstSentenceOfPage(this.model, page) ? page : page - 1;
    if (to < 1 || to > this.meta.pageCount) return toast(dir > 0 ? 'This is the last page.' : 'This is the first page.', 2500, 'jump');
    this.jump(firstSentenceOfPage(this.model, to), `Page ${to}`, to);
  }

  /** Buttons outside the app: lock screen, notification, headphones. */
  private onMedia(action: MediaAction) {
    if (this.disposed) return;
    if (action === 'play') { if (!this.narrator.playing) this.togglePlay(); }
    else if (action === 'pause') this.narrator.pause();
    else if (action === 'forward') this.skipTime(30);
    else if (action === 'back') this.skipTime(-30);
    else this.stepChapter(action === 'next' ? 1 : -1);
  }

  private openSleep() {
    const state = h('p', { class: 'sleep-state' });
    const chips = h('div', { class: 'chips' });
    const describe = () => {
      const s = this.sleep;
      state.textContent = !s ? 'Off. Reading goes on until you pause it.'
        : s.until !== null ? `Reading stops in ${Math.max(1, Math.ceil((s.until - Date.now()) / 60000))} min.`
          : 'Reading stops at the end of this chapter.';
      chips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.sleep === this.sleepChoice));
    };
    const pick = async (value: string) => {
      if (value === 'chapter') {
        const list = mainChapters(await this.loadChapters());
        const next = list.find((c) => c.sentence > this.narrator.index);
        if (list.length < 2) return toast('No chapters were found in this document. Choose a time instead.', 4500, 'sleep');
        if (!next) return toast('This is the last chapter: reading stops at the end of the document anyway.', 4500, 'sleep');
        this.setSleep({ until: null, chapterEnd: next.sentence }, value);
      } else if (value === 'off') this.setSleep(null, value);
      else this.setSleep({ until: Date.now() + Number(value) * 60000, chapterEnd: null }, value);
      describe();
      setTimeout(() => pop.close(), 350);
    };
    for (const [value, label] of [['off', 'Off'], ['15', '15 min'], ['30', '30 min'], ['60', '60 min'], ['chapter', 'End of chapter']]) {
      chips.append(h('button', { type: 'button', class: 'chip', 'data-sleep': value, onclick: () => pick(value) }, label));
    }
    describe();
    const pop = openPopover(this.sleepBtn, h('div', { class: 'sleep-pop' }, h('div', { class: 'speed-title' }, 'Sleep timer'), state, chips));
  }

  private sleepChoice = 'off';

  private setSleep(s: { until: number | null; chapterEnd: number | null } | null, choice = 'off') {
    this.sleep = s;
    this.sleepChoice = s ? choice : 'off';
    this.sleepDue = 0;
    if (this.sleepTick) clearInterval(this.sleepTick);
    this.sleepTick = s ? setInterval(() => this.checkSleep(false), 1000) : null;
    this.showSleep();
    if (s) {
      toast(s.until !== null
        ? `Sleep timer: reading stops in ${Math.round((s.until - Date.now()) / 60000)} minutes.`
        : 'Sleep timer: reading stops at the end of this chapter.', 3500, 'sleep');
    }
  }

  private showSleep() {
    const s = this.sleep;
    const left = this.sleepBtn.querySelector('.sleep-left')!;
    this.sleepBtn.setAttribute('aria-pressed', String(!!s));
    left.textContent = !s ? '' : s.until !== null ? `${Math.max(1, Math.ceil((s.until - Date.now()) / 60000))}m` : 'ch.';
    this.sleepBtn.setAttribute('aria-label', !s ? 'Sleep timer' : s.until !== null ? `Sleep timer: ${left.textContent!.replace('m', ' minutes')} left` : 'Sleep timer: until the end of the chapter');
  }

  /**
   * Stops the reading when the sleep timer says so. A time that has run out
   * waits for the sentence to finish (`atSentence`), but not for long.
   */
  private checkSleep(atSentence: boolean) {
    const s = this.sleep;
    if (!s) return;
    const now = Date.now();
    let stop = false;
    if (s.until !== null) {
      if (now >= s.until) {
        if (!this.sleepDue) this.sleepDue = now;
        stop = atSentence || !this.narrator.playing || now - this.sleepDue > 25_000;
      } else if (!atSentence) this.showSleep();
    } else if (s.chapterEnd !== null && atSentence && this.narrator.index >= s.chapterEnd) stop = true;
    if (!stop) return;
    const was = this.narrator.playing;
    const music = ambient.playing;
    if (music) ambient.stop();
    this.setSleep(null);
    if (was) {
      this.narrator.pause();
      toast(music ? 'Sleep timer: reading and the background sound have stopped. Your place is saved.' : 'Sleep timer: reading has stopped. Your place is saved.', 8000, 'sleep');
    }
  }

  private async exportPdf(mode: 'save' | 'share') {
    const list = this.annotator.list;
    if (list.length === 0) return toast('There are no marks to export yet.');
    toast('Creating your PDF with your marks…', 2500);
    try {
      const [file, pdf] = await Promise.all([getFile(this.meta.id), this.ensurePdf()]);
      if (!file || !pdf) throw new Error('The original PDF is not available');
      const bytes = await exportHighlightedPdf(await file.blob.arrayBuffer(), pdf, this.geo, list);
      const name = `${this.meta.title} (highlighted).pdf`;
      if (mode === 'share') {
        const where = await shareFile(bytes, name, 'application/pdf', this.meta.title);
        if (where) toast(`Saved to ${where}.`, 6000);
      } else {
        toast(`Saved “${name}” to ${await saveFile(bytes, name, 'application/pdf')}.`, 7000);
      }
    } catch (e) {
      console.error(e);
      toast(e instanceof ProtectedPdfError
        ? `${e.message} You can still save a summary of your notes.`
        : `The PDF could not be exported: ${(e as Error).message}`, 8000);
    }
  }

  /** The marks in `list` as one file: Word, PDF or plain text. */
  private async exportSummary(choice: SummaryChoice, list: Annotation[]) {
    if (list.length === 0) return toast('There are no notes to put in a summary yet.');
    try {
      const { buildSummary, summaryDocx, summaryPdf, summaryText, DOCX_MIME } = await import('../notes-summary');
      const summary = buildSummary(this.meta.title, list, { arrange: choice.arrange, meanings: settings().colorMeanings });
      let bytes: Uint8Array;
      let name = `${this.meta.title} - notes`;
      let mime: string;
      if (choice.format === 'docx') {
        bytes = new Uint8Array(await (await summaryDocx(summary)).arrayBuffer());
        name += '.docx';
        mime = DOCX_MIME;
      } else if (choice.format === 'pdf') {
        bytes = await summaryPdf(summary);
        name += '.pdf';
        mime = 'application/pdf';
      } else {
        bytes = new TextEncoder().encode(summaryText(summary));
        name += '.txt';
        mime = 'text/plain';
      }
      if (choice.mode === 'share') {
        const where = await shareFile(bytes, name, mime, `Notes: ${this.meta.title}`);
        if (where) toast(`Saved to ${where}.`, 6000, 'export');
      } else {
        toast(`Saved “${name}” to ${await saveFile(bytes, name, mime)}.`, 7000, 'export');
      }
    } catch (e) {
      console.error(e);
      toast(`The summary could not be made: ${(e as Error).message}`, 8000, 'export');
    }
  }

  private build() {
    const settingsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Reading settings' }, icon('settings'));
    settingsBtn.onclick = () => openSettings(this);
    this.viewBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Switch view' }, icon('text'));
    this.viewBtn.onclick = () => {
      if (!this.canShowPages()) return toast('Page view is not available for this document.');
      // (the button is not shown at all for documents that are not PDFs)
      this.setView(this.view?.kind === 'pages' ? 'text' : 'pages');
    };
    this.toolsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Marking tools', title: 'Marking tools', 'aria-pressed': 'false' }, icon('highlighter'));
    this.toolsBtn.onclick = () => this.toggleTools();
    this.findBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Search this document', title: 'Search', 'aria-pressed': 'false' }, icon('search'));
    this.findBtn.onclick = () => (this.find.isOpen ? this.closeFind() : this.openFind());
    this.bookmarkBtn = h('button', { class: 'icon-btn bm', type: 'button', 'aria-label': 'Bookmark this page', title: 'Bookmark this page', 'aria-pressed': 'false' }, icon('bookmark'));
    this.bookmarkBtn.onclick = () => this.toggleBookmark();
    this.navBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Go to: chapters, pages and bookmarks', title: 'Go to', 'aria-pressed': 'false' }, icon('contents'));
    this.navBtn.onclick = () => this.toggleNav();
    this.lookBtn = h('button', { class: 'icon-btn aa', type: 'button', 'aria-label': 'Reading comfort: background, font and bionic reading', title: 'Reading comfort', 'aria-pressed': 'false' },
      'A', h('small', {}, 'a'));
    this.lookBtn.onclick = () => this.toggleLook();
    this.notesBtn = h('button', { class: 'icon-btn with-count', type: 'button', 'aria-label': 'Notes and highlights', 'aria-pressed': 'false' },
      icon('note'), h('span', { class: 'count', hidden: true }));
    this.notesBtn.onclick = () => this.toggleNotes();

    const n = this.model.sentences.length;
    this.slider = h('input', {
      type: 'range', class: 'seek', min: 0, max: Math.max(0, n - 1), step: 1, value: this.narrator.index,
      'aria-label': 'Position in document',
    });
    this.status = h('div', { class: 'player-status', role: 'button', tabindex: 0, title: 'Go to a page or chapter' });
    this.status.onclick = () => this.toggleNav(true);

    const prev = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Previous sentence', title: 'Previous sentence' }, icon('prev'));
    const next = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Next sentence', title: 'Next sentence' }, icon('next'));
    const back30 = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Back 30 seconds', title: 'Back 30 seconds' }, icon('back30'));
    const fwd30 = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Forward 30 seconds', title: 'Forward 30 seconds' }, icon('fwd30'));
    const chapPrev = h('button', { class: 'icon-btn chap', type: 'button', 'aria-label': 'Previous chapter', title: 'Previous chapter' }, icon('chapPrev'));
    const chapNext = h('button', { class: 'icon-btn chap', type: 'button', 'aria-label': 'Next chapter', title: 'Next chapter' }, icon('chapNext'));
    this.musicBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sound: alpha waves and music', title: 'Sound: alpha waves and music', 'aria-pressed': String(ambient.playing) }, icon('music'));
    this.musicBtn.onclick = () => openSound();
    this.unsubAmbient = ambient.onChange(() => this.musicBtn.setAttribute('aria-pressed', String(ambient.playing)));
    this.sleepBtn = h('button', { class: 'icon-btn sleep', type: 'button', 'aria-label': 'Sleep timer', title: 'Sleep timer', 'aria-pressed': 'false' }, icon('moon'), h('span', { class: 'sleep-left' }));
    back30.onclick = () => this.skipTime(-30);
    fwd30.onclick = () => this.skipTime(30);
    chapPrev.onclick = () => this.stepChapter(-1);
    chapNext.onclick = () => this.stepChapter(1);
    this.sleepBtn.onclick = () => this.openSleep();
    this.playBtn = h('button', { class: 'play-btn', type: 'button', 'aria-label': 'Play' }, icon('play'));
    this.speedBtn = h('button', { class: 'pill-btn', type: 'button', 'aria-label': 'Reading speed' }, formatRate(this.narrator.rate));
    this.followBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Follow along (auto-scroll)', 'aria-pressed': String(settings().autoScroll) }, icon('follow'));
    const voiceBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Voice' }, icon('voice'));

    prev.onclick = () => this.narrator.prev();
    next.onclick = () => this.narrator.next();
    this.playBtn.onclick = () => this.togglePlay();
    this.speedBtn.onclick = () =>
      openSpeed(this.speedBtn, this.narrator.rate, (r) => {
        this.narrator.setRate(r);
        updateSettings({ rate: r });
        this.speedBtn.textContent = formatRate(r);
        this.updateStatus();
      });
    this.followBtn.onclick = () => {
      const on = !settings().autoScroll;
      updateSettings({ autoScroll: on });
      this.followBtn.setAttribute('aria-pressed', String(on));
      toast(on ? 'Follow along: on' : 'Follow along: off', 1800);
      if (on) this.scrollToSentence(this.narrator.index, 'smooth');
    };
    voiceBtn.onclick = () => openSettings(this);
    this.slider.oninput = () => {
      this.narrator.seek(Number(this.slider.value));
      this.scrollToSentence(this.narrator.index, 'instant');
    };


    const player = h('div', { class: 'player', role: 'region', 'aria-label': 'Audio controls' },
      this.slider,
      h('div', { class: 'player-row' },
        h('div', { class: 'player-side' }, this.status),
        h('div', { class: 'player-main' }, chapPrev, back30, prev, this.playBtn, next, fwd30, chapNext),
        h('div', { class: 'player-side end' }, this.musicBtn, this.sleepBtn, this.speedBtn, this.followBtn, voiceBtn),
      ),
    );

    this.fullPlay = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Play' }, icon('play'));
    this.fullPlay.onclick = () => this.togglePlay();
    this.fullWhere = h('span', { class: 'full-where' });
    const fullExit = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Leave full screen', title: 'Leave full screen' }, icon('shrink'));
    fullExit.onclick = () => this.setImmersive(false);

    this.root.replaceChildren(
      this.topbar = h('header', { class: 'topbar' },
        h('a', { href: '#/', class: 'icon-btn', 'aria-label': 'Back to library' }, icon('back')),
        h('h1', { class: 'doc-title' }, this.meta.title),
        h('div', { class: 'spacer' }),
        this.findBtn,
        this.bookmarkBtn,
        this.navBtn,
        this.isPdf ? this.viewBtn : null,
        this.lookBtn,
        this.toolsBtn,
        this.notesBtn,
        settingsBtn,
      ),
      this.main = h('main', { class: 'reader' },
        this.meta.ocrPages > 0
          ? h('div', { class: 'notice', hidden: true }, `${this.meta.ocrPages} page(s) were recognised with OCR, so some words may be wrong.`)
          : null,
      ),
      player,
      h('div', { class: 'full-bar', role: 'group', 'aria-label': 'Full screen controls' }, this.fullPlay, this.fullWhere, fullExit),
    );
    // The side panels sit between the top bar and the audio bar, whatever their heights.
    this.playerRO = new ResizeObserver(() => {
      this.root.style.setProperty('--player-h', `${player.offsetHeight}px`);
      this.root.style.setProperty('--top-h', `${this.topbar.offsetHeight}px`);
      // Messages appear just above the audio bar, however tall it is.
      document.body.style.setProperty('--toast-bottom', `${player.offsetHeight + 26}px`);
    });
    this.playerRO.observe(player);
    this.playerRO.observe(this.topbar);
  }

  private bindEvents() {
    const on = <K extends keyof WindowEventMap>(t: EventTarget, type: K | string, fn: (e: any) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, opts);
      this.cleanups.push(() => t.removeEventListener(type, fn, opts));
    };

    // Don't auto-scroll while the reader's finger or pen is on the screen.
    const down = () => { this.touching = true; if (this.touchTimer) clearTimeout(this.touchTimer); };
    const up = () => {
      if (this.touchTimer) clearTimeout(this.touchTimer);
      this.touchTimer = setTimeout(() => (this.touching = false), 1500);
    };
    on(window, 'pointerdown', down, { passive: true });
    on(window, 'pointerup', up, { passive: true });
    on(window, 'pointercancel', up, { passive: true });
    on(window, 'wheel', () => { down(); up(); }, { passive: true });
    // A pen held just above the page is about to mark: keep the page still under it.
    on(window, 'pointermove', (e: PointerEvent) => {
      if (e.pointerType === 'pen' && e.buttons === 0 && this.annotator.tool !== 'hand') { down(); up(); }
    }, { passive: true });

    // The bookmark button, page box and chapter list follow what is on screen.
    on(window, 'scroll', () => {
      this.whereTimer ??= setTimeout(() => {
        this.whereTimer = null;
        this.updateWhere();
      }, 160);
    }, { passive: true });

    on(document, 'keydown', (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !(e.target as Element)?.closest?.('dialog')) {
        e.preventDefault();
        return this.openFind();
      }
      if ((e.target as Element)?.closest?.('input, select, textarea, dialog')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.annotator.redo();
        else this.annotator.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.annotator.redo();
      } else if (e.key === ' ') { e.preventDefault(); this.togglePlay(); }
      else if (e.key === 'ArrowRight') { if (e.shiftKey) this.skipTime(30); else this.narrator.next(); }
      else if (e.key === 'ArrowLeft') { if (e.shiftKey) this.skipTime(-30); else this.narrator.prev(); }
    });

    // Leaving the browser's full screen (Esc, or a swipe) brings the bars back too.
    on(document, 'fullscreenchange', () => {
      if (!document.fullscreenElement && this.immersive && !isApp) this.setImmersive(false);
    });

    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.savePosition(true);
      else if (this.narrator.playing) this.requestWakeLock();
    });
    on(window, 'pagehide', () => this.savePosition(true));
  }

  private async initVoice() {
    const voices = await loadVoices();
    if (this.disposed) return;
    this.device.voice = pickVoice(voices, settings().voiceURI);
  }

  // ---------- narrator callbacks ----------

  private shown = -1;

  private showSentence(i: number) {
    if (this.shown !== i) {
      const before = this.shown;
      this.shown = i;
      this.view?.setActiveSentence(i);
      if (this.narrator.playing) {
        if (settings().autoScroll) this.followSentence(i);
        this.noteLeftOut(before, i);
        this.checkSleep(true);
      }
    }
    this.slider.value = String(i);
    this.updateStatus();
    this.savePosition(false);
  }

  /** The first few times the voice steps over something, say what it was and where to change that. */
  private noteLeftOut(from: number, to: number) {
    if (from < 0 || to <= from + 1 || to - from > 400 || settings().skipHints >= 3) return;
    let why: string | null = null;
    for (let k = from + 1; k < to && !why; k++) why = this.spoken.reason(k);
    if (!why) return;
    updateSettings({ skipHints: settings().skipHints + 1 });
    toast(`Left out: ${why}. You can change what is left out in ⚙ Settings.`, 6000, 'skip');
  }

  private showWord(i: number, start: number, end: number) {
    this.view?.setActiveWord(i, start, end);
  }

  private problem: HTMLElement | null = null;

  /** A message that stays above the audio bar until the next successful play. */
  private showProblem(message: string) {
    this.problem?.remove();
    const fix = h('button', { class: 'btn primary', type: 'button' }, 'How to fix');
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss' }, icon('close'));
    this.problem = h('div', { class: 'player-alert', role: 'alert' }, h('span', {}, message), fix, close);
    fix.onclick = () => openSettings(this, true);
    close.onclick = () => { this.problem?.remove(); this.problem = null; };
    document.querySelector('.player')?.prepend(this.problem);
  }

  private showState(playing: boolean) {
    if (playing) { this.problem?.remove(); this.problem = null; }
    this.playBtn.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.fullPlay.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.fullPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.root.classList.toggle('is-playing', playing);
    this.showMedia();
    if (!playing) this.showBuffering(false);
    if (playing) {
      this.requestWakeLock();
      if (settings().autoScroll) this.followSentence(this.narrator.index);
    } else {
      this.releaseWakeLock();
      this.view?.clearWord();
    }
  }

  // ---------- engines ----------

  /** Play/pause, offering the one-time voice download for the built-in voice. */
  async togglePlay() {
    if (this.narrator.playing) return this.narrator.pause();
    if (this.narrator === this.builtin) {
      const id = this.builtin.voiceId;
      if (!id || !(await isInstalled(id))) {
        const chosen = await voiceSetupDialog();
        if (!chosen) return;
        this.builtin.setVoice(chosen);
      }
    } else if (this.narrator === this.device && !speechSupported()) {
      return this.showProblem('This browser cannot use the tablet voices. Switch to the built-in voices in ⚙ Settings.');
    }
    this.narrator.play();
  }

  private narratorFor(kind: EngineKind): NarratorLike {
    if (kind === 'native' && this.native) return this.native;
    if (kind === 'device' && !isApp) return this.device;
    return this.builtin;
  }

  setEngine(kind: EngineKind) {
    const next = this.narratorFor(kind);
    if (next === this.narrator) return;
    const wasPlaying = this.narrator.playing;
    this.narrator.pause();
    next.index = this.narrator.index;
    next.rate = this.narrator.rate;
    this.narrator = next;
    updateSettings({ engine: kind });
    this.problem?.remove();
    if (wasPlaying) this.togglePlay();
  }

  setBuiltinVoice(id: string) {
    this.builtin.setVoice(id);
    if (this.narrator !== this.builtin) this.setEngine('builtin');
  }

  private showBuffering(busy: boolean, message?: string) {
    this.playBtn.classList.toggle('busy', busy);
    if (busy && message) {
      const sub = /next sentence/.test(message)
        ? 'The voice is being created on this tablet.'
        : /Restarting/.test(message)
          ? 'Trying a faster way to run the voice.'
          : 'This takes longest the first time.';
      this.status.replaceChildren(h('strong', {}, message), h('span', {}, sub));
    } else this.updateStatus();
  }

  /** Keeps the lock-screen and notification controls up to date. */
  private showMedia() {
    const i = this.narrator.index;
    const list = this.chapters ? mainChapters(this.chapters) : [];
    const chapter = list.length >= 2 ? list[chapterAt(list, i)]?.title : undefined;
    const where = `Page ${this.pageOf(i)} of ${this.meta.pageCount}`;
    this.media.update(this.meta.title, chapter ? `${where} · ${chapter.length > 60 ? chapter.slice(0, 58) + '…' : chapter}` : where, this.narrator.playing);
  }

  // ---------- helpers ----------

  private pageOf(i: number): number {
    const s = this.model.sentences[i];
    return s ? this.model.paras[s.para].page : 1;
  }

  private updateStatus() {
    const i = this.narrator.index;
    const n = this.model.sentences.length;
    if (n === 0) { this.status.textContent = ''; return; }
    const pct = Math.round((this.model.charsBefore[i] / Math.max(1, this.model.totalChars)) * 100);
    // ~14 letters per second at normal speed; parts that are left out take no time.
    const secs = (this.spoken.total - this.spoken.before(i)) / (14 * this.narrator.rate);
    const hrs = Math.floor(secs / 3600);
    const mins = Math.round((secs % 3600) / 60);
    const left = hrs > 0 ? `${hrs} h ${mins} min left` : `${Math.max(1, mins)} min left`;
    this.status.replaceChildren(
      h('strong', {}, `Page ${this.pageOf(i)} of ${this.meta.pageCount}`),
      h('span', {}, `${pct}% · ${left}`),
    );
    this.showMedia();
  }

  private followSentence(i: number) {
    if (this.touching || this.annotator?.isOpen || this.annotator?.isMarking) return;
    // While the reader is looking through search results, the page stays where they put it.
    if (this.find.isOpen && this.hits.length > 0) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // never move text out from under a selection
    const r = this.view?.sentenceRect(i);
    if (!r) return;
    const top = this.topEdge() + 8;
    const bottom = window.innerHeight - (this.immersive ? 90 : 170);
    if (r.top < top || r.bottom > bottom - (bottom - top) * 0.25) this.scrollToSentence(i, 'smooth');
  }

  private scrollToSentence(i: number, behavior: ScrollBehavior) {
    this.view?.scrollToSentence(i, behavior);
  }

  private savePosition(now: boolean) {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    const write = () => {
      const i = this.narrator.index;
      const n = this.model.sentences.length;
      const progress = n <= 1 ? 0 : Math.min(1, this.model.charsBefore[i + 1] / Math.max(1, this.model.totalChars));
      updateDoc(this.meta.id, { position: i, progress: i === 0 ? 0 : progress });
    };
    if (now) write();
    else this.saveTimer = setTimeout(write, 800);
  }

  private async requestWakeLock() {
    if (isApp) {
      KeepAwake.keepAwake().catch(() => {});
      return;
    }
    try {
      if (this.wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
    } catch {
      /* not allowed – fine */
    }
  }

  private releaseWakeLock() {
    if (isApp) KeepAwake.allowSleep().catch(() => {});
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }
}

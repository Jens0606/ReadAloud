import { getDoc, getFile, getText, updateDoc } from '../db';
import { notesMarkdown } from '../annotations';
import { exportHighlightedPdf, ProtectedPdfError } from '../export-pdf';
import { openPdf } from '../extract';
import { saveFile, shareFile } from '../files';
import { Geometry } from '../geometry';
import { reextract } from '../importer';
import { GEOMETRY_VERSION, type Annotation, type DocText } from '../types';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Annotator } from './annotate';
import { NotesPanel } from './notes';
import { PageView } from './pageview';
import { TextView } from './textview';
import type { DocView } from './view';
import { settings, updateSettings } from '../settings';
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
import { openSettings, openSpeed, formatRate, type ReaderControls } from './reader-settings';

export type Dispose = () => void;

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
    root.replaceChildren(h('main', { class: 'empty' }, icon('book'), h('h2', {}, meta.title), msg, h('div', { class: 'progress big', style: 'max-width:420px;margin:16px auto' }, bar)));
    try {
      await reextract(id, (p) => {
        msg.textContent = p.message;
        bar.style.width = `${Math.round(((p.page - 1 + (p.pageProgress ?? 1)) / p.total) * 100)}%`;
      }, () => {});
      [meta, text] = await Promise.all([getDoc(id), getText(id)]);
    } catch (e) {
      console.warn('[reader] could not add page positions', e);
    }
    if (!meta || !text) return () => {};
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

  constructor(private root: HTMLElement, private meta: DocMeta, private text: DocText, private model: TextModel) {
    this.geo = new Geometry(text, model);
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
    this.device = new Narrator(model, ev);
    this.builtin = new PiperNarrator(model, ev, meta.id);
    this.builtin.voiceId = settings().builtinVoice;
    if (isApp) {
      this.native = new NativeNarrator(model, ev);
      this.native.voiceName = settings().nativeVoice;
    }
    const start = Math.min(meta.position, Math.max(0, model.sentences.length - 1));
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
      onReadFrom: (i) => {
        this.narrator.seek(i);
        if (!this.narrator.playing) this.togglePlay();
      },
      onChange: (list) => this.onAnnotations(list),
    });
    this.notes = new NotesPanel({
      onJump: (a) => this.jumpTo(a),
      onEditNote: (a) => this.annotator.commentDialog(a),
      onDelete: (a) => this.annotator.remove(a),
      onExportPdf: (mode) => this.exportPdf(mode),
      onExportNotes: (mode) => this.exportNotes(mode),
      onClose: () => this.toggleNotes(false),
    });
    root.append(this.notes.el);
    this.toggleNotes(settings().notesOpen && window.innerWidth >= 1100, false);
    this.bindEvents();
    this.initVoice();
    this.updateStatus();

    this.setView(this.canShowPages() ? settings().view : 'text', false).then(() => {
      if (this.disposed) return;
      this.annotator.load().catch((e) => console.warn('[reader] could not load highlights', e));
      if (meta.position > 0) toast(`Resuming on page ${this.pageOf(this.narrator.index)}`);
    });
  }

  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.savePosition(true);
    this.device.destroy();
    this.builtin.destroy();
    this.native?.destroy();
    this.clearMediaSession();
    this.releaseWakeLock();
    this.annotator.destroy();
    this.view?.destroy();
    this.view = null;
    this.playerRO?.disconnect();
    this.cleanups.forEach((c) => c());
    this.root.classList.remove('notes-open', 'view-pages', 'view-text', 'is-playing');
    const pdf = this.pdf;
    this.pdf = null;
    pdf?.destroy().catch(() => {});
  };

  // ---------- views (real PDF pages / reflowed text) ----------

  /** Page view needs the stored text positions (and the PDF itself). */
  private canShowPages(): boolean {
    return (this.text.geom ?? 0) >= GEOMETRY_VERSION && this.text.pages.every((p) => p.w && p.h);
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
      next = new TextView(this.model);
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
    if (remember) updateSettings({ view: kind });
    this.viewBtn.replaceChildren(icon(kind === 'pages' ? 'text' : 'pages'));
    this.viewBtn.setAttribute('aria-label', kind === 'pages' ? 'Switch to text view' : 'Switch to page view');
    this.viewBtn.title = kind === 'pages' ? 'Text view' : 'Page view';
    this.annotator.attach(next);
    next.setAnnotations(this.annotator.list);
    next.setActiveSentence(this.narrator.index);
    // Wait a frame so sizes are known, then go to the reading position
    // (a document that has not been started opens at the very top: the cover).
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    if (this.view !== next) return;
    if (this.narrator.index === 0) window.scrollTo(0, 0);
    else next.scrollToSentence(this.narrator.index, 'instant' as ScrollBehavior);
  }

  // ---------- highlights & notes ----------

  private onAnnotations(list: Annotation[]) {
    this.view?.setAnnotations(list);
    this.notes.render(list);
    const badge = this.notesBtn.querySelector('.count');
    if (badge) {
      badge.textContent = list.length ? String(list.length) : '';
      badge.toggleAttribute('hidden', list.length === 0);
    }
  }

  private toggleNotes(open?: boolean, remember = true) {
    const on = open ?? !this.root.classList.contains('notes-open');
    this.root.classList.toggle('notes-open', on);
    this.notesBtn.setAttribute('aria-pressed', String(on));
    if (remember) updateSettings({ notesOpen: on });
  }

  private jumpTo(a: Annotation) {
    const r = a.ranges[0];
    if (!r || !this.view) return;
    this.view.scrollToRange(r, 'smooth');
    if (window.innerWidth < 1100) this.toggleNotes(false, false);
  }

  private async exportPdf(mode: 'save' | 'share') {
    const list = this.annotator.list;
    if (list.length === 0) return toast('There are no highlights to export yet.');
    toast('Creating your PDF with highlights…', 2500);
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
        ? `${e.message} You can still export your notes as text.`
        : `The PDF could not be exported: ${(e as Error).message}`, 8000);
    }
  }

  private async exportNotes(mode: 'save' | 'share') {
    const list = this.annotator.list;
    if (list.length === 0) return toast('There are no notes to export yet.');
    const bytes = new TextEncoder().encode(notesMarkdown(this.meta.title, list));
    const name = `${this.meta.title} - notes.md`;
    try {
      if (mode === 'share') {
        const where = await shareFile(bytes, name, 'text/markdown', `Notes: ${this.meta.title}`);
        if (where) toast(`Saved to ${where}.`, 6000);
      } else {
        toast(`Saved “${name}” to ${await saveFile(bytes, name, 'text/markdown')}.`, 7000);
      }
    } catch (e) {
      toast(`The notes could not be exported: ${(e as Error).message}`, 8000);
    }
  }

  private build() {
    const settingsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Reading settings' }, icon('settings'));
    settingsBtn.onclick = () => openSettings(this);
    this.viewBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Switch view' }, icon('text'));
    this.viewBtn.onclick = () => {
      if (!this.canShowPages()) return toast('Page view is not available for this document.');
      this.setView(this.view?.kind === 'pages' ? 'text' : 'pages');
    };
    this.notesBtn = h('button', { class: 'icon-btn with-count', type: 'button', 'aria-label': 'Notes and highlights', 'aria-pressed': 'false' },
      icon('note'), h('span', { class: 'count', hidden: true }));
    this.notesBtn.onclick = () => this.toggleNotes();

    const n = this.model.sentences.length;
    this.slider = h('input', {
      type: 'range', class: 'seek', min: 0, max: Math.max(0, n - 1), step: 1, value: this.narrator.index,
      'aria-label': 'Position in document',
    });
    this.status = h('div', { class: 'player-status' });

    const prev = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Previous sentence' }, icon('prev'));
    const next = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Next sentence' }, icon('next'));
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
        h('div', { class: 'player-main' }, prev, this.playBtn, next),
        h('div', { class: 'player-side end' }, this.speedBtn, this.followBtn, voiceBtn),
      ),
    );

    this.root.replaceChildren(
      h('header', { class: 'topbar' },
        h('a', { href: '#/', class: 'icon-btn', 'aria-label': 'Back to library' }, icon('back')),
        h('h1', { class: 'doc-title' }, this.meta.title),
        h('div', { class: 'spacer' }),
        this.viewBtn,
        this.notesBtn,
        settingsBtn,
      ),
      this.main = h('main', { class: 'reader' },
        this.meta.ocrPages > 0
          ? h('div', { class: 'notice', hidden: true }, `${this.meta.ocrPages} page(s) were recognised with OCR, so some words may be wrong.`)
          : null,
      ),
      player,
    );
    // The notes panel sits between the top bar and the audio bar.
    this.playerRO = new ResizeObserver(() => this.root.style.setProperty('--player-h', `${player.offsetHeight}px`));
    this.playerRO.observe(player);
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

    on(document, 'keydown', (e: KeyboardEvent) => {
      if ((e.target as Element)?.closest?.('input, select, textarea, dialog')) return;
      if (e.key === ' ') { e.preventDefault(); this.togglePlay(); }
      else if (e.key === 'ArrowRight') this.narrator.next();
      else if (e.key === 'ArrowLeft') this.narrator.prev();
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
      this.shown = i;
      this.view?.setActiveSentence(i);
      if (settings().autoScroll && this.narrator.playing) this.followSentence(i);
    }
    this.slider.value = String(i);
    this.updateStatus();
    this.savePosition(false);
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
    this.root.classList.toggle('is-playing', playing);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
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
    this.setupMediaSession();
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

  private setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.metadata = new MediaMetadata({ title: this.meta.title, artist: 'ReadAloud', album: `${this.meta.pageCount} pages` });
    const set = (a: MediaSessionAction, fn: (() => void) | null) => { try { ms.setActionHandler(a, fn); } catch { /* unsupported */ } };
    set('play', () => { if (!this.narrator.playing) this.togglePlay(); });
    set('pause', () => this.narrator.pause());
    set('previoustrack', () => this.narrator.prev());
    set('nexttrack', () => this.narrator.next());
    set('seekbackward', () => this.narrator.seek(this.narrator.index - 3));
    set('seekforward', () => this.narrator.seek(this.narrator.index + 3));
  }

  private clearMediaSession() {
    if (!('mediaSession' in navigator)) return;
    for (const a of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward'] as MediaSessionAction[]) {
      try { navigator.mediaSession.setActionHandler(a, null); } catch { /* ignore */ }
    }
    navigator.mediaSession.metadata = null;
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
    // ~14 characters per second at normal speed.
    const secs = (this.model.totalChars - this.model.charsBefore[i]) / (14 * this.narrator.rate);
    const hrs = Math.floor(secs / 3600);
    const mins = Math.round((secs % 3600) / 60);
    const left = hrs > 0 ? `${hrs} h ${mins} min left` : `${Math.max(1, mins)} min left`;
    this.status.replaceChildren(
      h('strong', {}, `Page ${this.pageOf(i)} of ${this.meta.pageCount}`),
      h('span', {}, `${pct}% · ${left}`),
    );
  }

  private followSentence(i: number) {
    if (this.touching || this.annotator?.isOpen) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // never move text out from under a selection
    const r = this.view?.sentenceRect(i);
    if (!r) return;
    const top = 80;
    const bottom = window.innerHeight - 170;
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

import { getDoc, getText, updateDoc } from '../db';
import { settings, updateSettings } from '../settings';
import { Narrator } from '../speech';
import { buildModel, type TextModel } from '../textmodel';
import type { DocMeta } from '../types';
import { loadVoices, pickVoice, speechSupported } from '../voices';
import { h, icon, toast } from './dom';
import { paintHighlight, rangeForOffsets } from './ranges';
import { openSettings, openSpeed, formatRate } from './reader-settings';

export type Dispose = () => void;

export async function renderReader(root: HTMLElement, id: string): Promise<Dispose> {
  const [meta, text] = await Promise.all([getDoc(id), getText(id)]);
  if (!meta || !text) {
    root.replaceChildren(
      h('main', { class: 'empty' }, h('h2', {}, 'Document not found'), h('a', { href: '#/', class: 'btn' }, 'Back to library')),
    );
    return () => {};
  }
  await updateDoc(id, { lastOpenedAt: Date.now() });
  const model = buildModel(text);
  return new ReaderView(root, meta, model).dispose;
}

class ReaderView {
  private narrator: Narrator;
  private sentenceEls: HTMLElement[] = [];
  private paraEls: HTMLElement[] = [];
  private article: HTMLElement;
  private active: HTMLElement | null = null;
  private playBtn!: HTMLButtonElement;
  private slider!: HTMLInputElement;
  private status!: HTMLElement;
  private speedBtn!: HTMLButtonElement;
  private followBtn!: HTMLButtonElement;
  private chip: HTMLButtonElement;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private touching = false;
  private touchTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private cleanups: (() => void)[] = [];
  private disposed = false;

  constructor(private root: HTMLElement, private meta: DocMeta, private model: TextModel) {
    this.narrator = new Narrator(model, {
      onSentence: (i) => this.showSentence(i),
      onWord: (i, a, b) => this.showWord(i, a, b),
      onState: (p) => this.showState(p),
      onFinished: () => toast('Finished reading 🎉'),
      onError: (m) => this.showProblem(m),
      onFallback: (mode) =>
        toast(mode === 'lang'
          ? 'Your chosen voice did not work, so ReadAloud is trying your tablet’s default voice for this language.'
          : 'Trying your tablet’s default voice instead.', 6000),
    });
    this.narrator.rate = settings().rate;
    this.narrator.index = Math.min(meta.position, Math.max(0, model.sentences.length - 1));

    this.article = this.renderText();
    this.chip = h('button', { class: 'read-here', type: 'button', hidden: true }, icon('play'), 'Read from here');
    this.build();
    this.bindEvents();
    this.initVoice();

    // Restore position.
    requestAnimationFrame(() => {
      this.showSentence(this.narrator.index);
      this.scrollToSentence(this.narrator.index, 'instant');
      if (meta.position > 0) toast(`Resuming on page ${this.pageOf(this.narrator.index)}`);
    });
  }

  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.savePosition(true);
    this.narrator.destroy();
    this.releaseWakeLock();
    paintHighlight('tts-word', []);
    this.cleanups.forEach((c) => c());
  };

  // ---------- rendering ----------

  private renderText(): HTMLElement {
    const article = h('article', { class: 'reader-text', lang: 'en' });
    const { paras, sentences } = this.model;
    let pi = 0;
    const frag = document.createDocumentFragment();
    const pages = new Map<number, HTMLElement>();
    for (const p of paras) {
      let section = pages.get(p.page);
      if (!section) {
        section = h('section', { class: 'page', 'data-page': p.page }, h('div', { class: 'page-marker' }, `Page ${p.page}`));
        pages.set(p.page, section);
        frag.append(section);
      }
      const pe = h('p', { 'data-p': pi++ });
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
      this.paraEls.push(pe);
      section.append(pe);
    }
    if (paras.length === 0) {
      frag.append(h('p', { class: 'muted' }, 'No readable text was found in this PDF.'));
    }
    article.append(frag);
    return article;
  }

  private build() {
    const settingsBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Reading settings' }, icon('settings'));
    settingsBtn.onclick = () => openSettings(this.narrator);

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
    this.playBtn.onclick = () => this.narrator.toggle();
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
    voiceBtn.onclick = () => openSettings(this.narrator);
    this.slider.oninput = () => {
      this.narrator.seek(Number(this.slider.value));
      this.scrollToSentence(this.narrator.index, 'instant');
    };

    if (!speechSupported()) {
      this.playBtn.disabled = true;
      toast('Reading aloud is not supported in this browser. Please use Chrome.', 8000);
    }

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
        settingsBtn,
      ),
      h('main', { class: 'reader' },
        this.meta.ocrPages > 0
          ? h('div', { class: 'notice' }, `${this.meta.ocrPages} page(s) were recognised with OCR, so some words may be wrong.`)
          : null,
        this.article,
      ),
      this.chip,
      player,
    );
  }

  private bindEvents() {
    const on = <K extends keyof WindowEventMap>(t: EventTarget, type: K | string, fn: (e: any) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, opts);
      this.cleanups.push(() => t.removeEventListener(type, fn, opts));
    };

    // "Read from here": tapping a sentence (without selecting text) offers a chip.
    on(this.article, 'click', (e: MouseEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const se = (e.target as Element).closest?.('.s') as HTMLElement | null;
      if (!se) return this.hideChip();
      const idx = Number(se.dataset.s);
      this.chip.hidden = false;
      this.chip.dataset.s = String(idx);
      const cw = this.chip.offsetWidth || 180;
      this.chip.style.left = Math.max(8, Math.min(window.innerWidth - cw - 8, e.clientX - cw / 2)) + 'px';
      this.chip.style.top = Math.max(80, e.clientY - 70) + 'px';
    });
    this.chip.onclick = () => {
      const idx = Number(this.chip.dataset.s);
      this.hideChip();
      this.narrator.seek(idx);
      if (!this.narrator.playing) this.narrator.play();
    };
    on(window, 'scroll', () => this.hideChip(), { passive: true });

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
      if (e.key === ' ') { e.preventDefault(); this.narrator.toggle(); }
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
    this.narrator.voice = pickVoice(voices, settings().voiceURI);
    if (speechSupported() && voices.length === 0) {
      toast('No voices found on this device. See Settings for how to install one.', 6000);
    }
  }

  // ---------- narrator callbacks ----------

  private showSentence(i: number) {
    const el = this.sentenceEls[i];
    if (this.active !== el) {
      this.active?.classList.remove('active');
      el?.classList.add('active');
      this.active = el ?? null;
      paintHighlight('tts-word', []);
      if (settings().autoScroll && this.narrator.playing) this.followSentence(i);
    }
    this.slider.value = String(i);
    this.updateStatus();
    this.savePosition(false);
  }

  private showWord(i: number, start: number, end: number) {
    const el = this.sentenceEls[i];
    if (!el) return;
    const r = rangeForOffsets(el, start, end);
    paintHighlight('tts-word', r ? [r] : []);
  }

  private problem: HTMLElement | null = null;

  /** A message that stays above the audio bar until the next successful play. */
  private showProblem(message: string) {
    this.problem?.remove();
    const fix = h('button', { class: 'btn primary', type: 'button' }, 'How to fix');
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss' }, icon('close'));
    this.problem = h('div', { class: 'player-alert', role: 'alert' }, h('span', {}, message), fix, close);
    fix.onclick = () => openSettings(this.narrator, true);
    close.onclick = () => { this.problem?.remove(); this.problem = null; };
    document.querySelector('.player')?.prepend(this.problem);
  }

  private showState(playing: boolean) {
    if (playing) { this.problem?.remove(); this.problem = null; }
    this.playBtn.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.root.classList.toggle('is-playing', playing);
    if (playing) {
      this.requestWakeLock();
      if (settings().autoScroll) this.followSentence(this.narrator.index);
    } else {
      this.releaseWakeLock();
      paintHighlight('tts-word', []);
    }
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
    if (this.touching) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // never move text out from under a selection
    const el = this.sentenceEls[i];
    if (!el) return;
    const r = el.getBoundingClientRect();
    const top = 80;
    const bottom = window.innerHeight - 170;
    if (r.top < top || r.bottom > bottom - (bottom - top) * 0.25) this.scrollToSentence(i, 'smooth');
  }

  private scrollToSentence(i: number, behavior: ScrollBehavior) {
    const el = this.sentenceEls[i];
    if (!el) return;
    const r = el.getBoundingClientRect();
    const y = window.scrollY + r.top - (window.innerHeight - 170) * 0.3;
    window.scrollTo({ top: Math.max(0, y), behavior });
  }

  private hideChip() {
    this.chip.hidden = true;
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
    try {
      if (this.wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
    } catch {
      /* not allowed – fine */
    }
  }

  private releaseWakeLock() {
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }
}

// "Reading comfort" side panel: the background colour, how the document is
// shown, bionic reading, and the font, size and spacing of the text view.
import { FONTS, FONT_SIZES, LINE_HEIGHTS, PAPERS, TEXT_WIDTHS, customPaper, type FontId, type TextWidth } from '../look';
import { settings, type Settings } from '../settings';
import { h, icon } from './dom';

export interface LookState {
  view: 'pages' | 'text';
  bionic: boolean;
  canShowPages: boolean;
  /** only PDFs have real pages to show (absent: it is a PDF) */
  isPdf?: boolean;
}

interface Options {
  /** A change to the look that is kept for every document. */
  onLook(patch: Partial<Settings>): void;
  onView(kind: 'pages' | 'text'): void;
  onBionic(on: boolean): void;
  onFullScreen(): void;
  onClose(): void;
}

export class LookPanel {
  readonly el: HTMLElement;
  private state: LookState = { view: 'pages', bionic: true, canShowPages: true };
  private paperBtns = new Map<string, HTMLButtonElement>();
  private mineBtn: HTMLButtonElement;
  private colorInput: HTMLInputElement;
  private tint: HTMLInputElement;
  private viewBtns = {} as Record<'pages' | 'text', HTMLButtonElement>;
  private bionic: HTMLInputElement;
  private bionicNew: HTMLInputElement;
  private textNote: HTMLElement;
  private viewSection!: HTMLElement;
  private tintRow!: HTMLElement;
  private fontBtns = new Map<FontId, HTMLButtonElement>();
  private sizeOut: HTMLOutputElement;
  private smaller: HTMLButtonElement;
  private larger: HTMLButtonElement;
  private lineBtns = new Map<number, HTMLButtonElement>();
  private widthBtns = new Map<TextWidth, HTMLButtonElement>();

  constructor(o: Options) {
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close reading comfort' }, icon('close'));
    close.onclick = () => o.onClose();

    // ---- background ----
    const papers = h('div', { class: 'look-papers' });
    const paperBtn = (id: string, label: string, bg: string | null, text: string | null, cls = '') => {
      const dot = h('i', {}, id === 'auto' ? '' : 'Aa');
      const b = h('button', { class: `look-paper ${cls}`.trim(), type: 'button', 'aria-pressed': 'false', 'data-paper': id, title: label }, dot, h('span', {}, label));
      if (bg) b.style.setProperty('--c', bg);
      if (text) b.style.setProperty('--t', text);
      b.onclick = () => o.onLook({ paper: id });
      this.paperBtns.set(id, b);
      papers.append(b);
      return b;
    };
    paperBtn('auto', 'Auto', null, null, 'auto');
    for (const p of PAPERS) paperBtn(p.id, p.label, p.bg, p.text);

    // The reader's own colour: the tablet's colour picker.
    this.colorInput = h('input', { type: 'color', class: 'look-color', tabindex: -1, 'aria-hidden': 'true' });
    this.mineBtn = h('button', { class: 'look-paper mine', type: 'button', 'aria-pressed': 'false', 'data-paper': 'custom', title: 'Choose my own colour' },
      h('i', {}, 'Aa'), h('span', {}, 'My colour'));
    this.mineBtn.onclick = () => {
      const s = settings();
      // The first tap brings back the colour chosen before; tapping it again opens the picker.
      if (s.paperCustom && s.paper !== s.paperCustom) return o.onLook({ paper: s.paperCustom });
      this.colorInput.value = s.paperCustom ?? '#f3e9d2';
      try {
        (this.colorInput as HTMLInputElement & { showPicker?: () => void }).showPicker?.() ?? this.colorInput.click();
      } catch {
        this.colorInput.click();
      }
    };
    this.colorInput.oninput = () => o.onLook({ paper: this.colorInput.value, paperCustom: this.colorInput.value });
    papers.append(this.mineBtn, this.colorInput);

    this.tint = h('input', { type: 'checkbox', class: 'switch', role: 'switch' });
    this.tint.onchange = () => o.onLook({ tintPages: this.tint.checked });
    const tintRow = h('label', { class: 'look-toggle' },
      h('span', {}, 'Colour the PDF pages too', h('small', {}, 'Off: the pages stay exactly as printed.')), this.tint);

    // ---- pages or text ----
    const views = h('div', { class: 'look-seg' });
    for (const [kind, label, ic] of [['pages', 'Real pages', 'pages'], ['text', 'Text', 'text']] as const) {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', 'data-view': kind }, label);
      b.prepend(icon(ic));
      b.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;gap:8px';
      b.onclick = () => o.onView(kind);
      this.viewBtns[kind] = b;
      views.append(b);
    }

    // ---- text view ----
    this.textNote = h('p', { class: 'look-note', hidden: true }, 'These change the Text view. Using one switches to it.');
    this.bionic = h('input', { type: 'checkbox', class: 'switch', role: 'switch', 'data-bionic': '' });
    this.bionic.onchange = () => o.onBionic(this.bionic.checked);
    const bionicLabel = h('span', {}, 'Bionic reading');
    const bionicEg = h('small', {});
    bionicEg.innerHTML = '<b>Th</b>e <b>sta</b>rt <b>o</b>f <b>ea</b>ch <b>wo</b>rd <b>i</b>s <b>bo</b>ld, <b>t</b>o <b>gui</b>de <b>th</b>e <b>ey</b>e.';
    bionicLabel.append(bionicEg);
    const bionicRow = h('label', { class: 'look-toggle' }, bionicLabel, this.bionic);
    this.bionicNew = h('input', { type: 'checkbox', class: 'switch', role: 'switch', 'data-bionic-new': '' });
    this.bionicNew.onchange = () => o.onLook({ bionicDefault: this.bionicNew.checked });
    const bionicNewRow = h('label', { class: 'look-toggle' },
      h('span', {}, 'Use it for new documents', h('small', {}, 'A document you add opens as text with bionic reading.')), this.bionicNew);

    const fonts = h('div', { class: 'look-fonts' });
    for (const f of FONTS) {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', 'data-font': f.id }, f.label);
      b.style.fontFamily = f.css;
      b.onclick = () => o.onLook({ font: f.id });
      this.fontBtns.set(f.id, b);
      fonts.append(b);
    }

    this.smaller = h('button', { class: 'chip', type: 'button', 'aria-label': 'Smaller text' }, 'A−');
    this.larger = h('button', { class: 'chip', type: 'button', 'aria-label': 'Larger text' }, 'A+');
    this.sizeOut = h('output', { 'aria-live': 'polite' });
    const step = (dir: 1 | -1) => {
      const next = Math.round((settings().fontSize + dir * FONT_SIZES.step) * 10) / 10;
      o.onLook({ fontSize: Math.max(FONT_SIZES.min, Math.min(FONT_SIZES.max, next)) });
    };
    this.smaller.onclick = () => step(-1);
    this.larger.onclick = () => step(1);

    const lines = h('div', { class: 'look-seg' });
    for (const l of LINE_HEIGHTS) {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, l.label);
      b.onclick = () => o.onLook({ lineHeight: l.value });
      this.lineBtns.set(l.value, b);
      lines.append(b);
    }
    const widths = h('div', { class: 'look-seg' });
    for (const w of TEXT_WIDTHS) {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false' }, w.label);
      b.onclick = () => o.onLook({ textWidth: w.id });
      this.widthBtns.set(w.id, b);
      widths.append(b);
    }

    const full = h('button', { class: 'btn look-full', type: 'button' }, icon('expand'), 'Read full screen');
    full.onclick = () => o.onFullScreen();

    this.el = h('aside', { class: 'side look', 'aria-label': 'Reading comfort' },
      h('div', { class: 'notes-head' }, h('h2', {}, 'Reading comfort'), close),
      h('div', { class: 'look-body' },
        h('section', {}, h('h3', {}, 'Background'), papers, (this.tintRow = tintRow)),
        (this.viewSection = h('section', {}, h('h3', {}, 'Show as'), views)),
        h('section', {},
          h('h3', {}, 'Text'),
          this.textNote,
          bionicRow,
          bionicNewRow,
          h('div', { class: 'look-row' }, h('span', {}, 'Font')),
          fonts,
          h('div', { class: 'look-row' }, h('span', {}, 'Size'), h('div', { class: 'look-size' }, this.smaller, this.sizeOut, this.larger)),
          h('div', { class: 'look-row' }, h('span', {}, 'Line spacing'), lines),
          h('div', { class: 'look-row' }, h('span', {}, 'Line length'), widths),
        ),
        h('section', {}, full, h('p', { class: 'hint' }, 'Hides the bars so only the document shows. A small button brings them back.')),
      ),
    );
    this.sync();
  }

  /** What this document is showing right now. */
  setState(state: LookState) {
    this.state = state;
    this.sync();
  }

  /** Brings every control in line with the settings. */
  sync() {
    const s = settings();
    const chosen = s.paper.startsWith('#') ? 'custom' : s.paper;
    for (const [id, b] of this.paperBtns) b.setAttribute('aria-pressed', String(id === chosen));
    this.mineBtn.setAttribute('aria-pressed', String(chosen === 'custom'));
    const dot = this.mineBtn.querySelector('i') as HTMLElement;
    if (s.paperCustom) {
      const p = customPaper(s.paperCustom);
      this.mineBtn.style.setProperty('--c', p.bg);
      this.mineBtn.style.setProperty('--t', p.text);
      dot.textContent = 'Aa';
    } else {
      this.mineBtn.style.removeProperty('--c');
      dot.replaceChildren(icon('plus'));
      this.mineBtn.style.setProperty('--t', '#fff');
    }
    this.tint.checked = s.tintPages;

    const { view, bionic, canShowPages } = this.state;
    for (const kind of ['pages', 'text'] as const) {
      this.viewBtns[kind].setAttribute('aria-pressed', String(view === kind));
      this.viewBtns[kind].classList.toggle('on', view === kind);
    }
    this.viewBtns.pages.disabled = !canShowPages;
    // A Word file, e-book, article or text has no pages of its own to show.
    this.viewSection.hidden = this.tintRow.hidden = this.state.isPdf === false;
    this.textNote.hidden = view === 'text';
    this.bionic.checked = bionic && view === 'text';
    this.bionicNew.checked = s.bionicDefault;

    const press = (b: HTMLButtonElement, on: boolean) => {
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', on);
    };
    for (const [id, b] of this.fontBtns) press(b, id === s.font);
    for (const [v, b] of this.lineBtns) press(b, Math.abs(v - s.lineHeight) < 0.01);
    for (const [id, b] of this.widthBtns) press(b, id === s.textWidth);
    this.sizeOut.textContent = `${Math.round(s.fontSize * 100)}%`;
    this.smaller.disabled = s.fontSize <= FONT_SIZES.min + 0.001;
    this.larger.disabled = s.fontSize >= FONT_SIZES.max - 0.001;
  }
}

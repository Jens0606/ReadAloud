// The floating tool panel: pick a marking tool, its colour and (for the pen)
// its thickness. It can be dragged anywhere and stays where it was left.
import { colorLabel, hexOf, HIGHLIGHT_COLORS, hslHex, INK_COLORS, shownColor } from '../colors';
import { isColorTool, onSettings, PEN_WIDTHS, settings, updateSettings, type ColorTool, type Tool } from '../settings';
import { h, icon } from './dom';
import { legend, openMeanings } from './meanings';

interface Options {
  host: HTMLElement;
  onTool(tool: Tool): void;
  onUndo(): void;
  onRedo(): void;
  onClose(): void;
  /** the document has no pages to draw on: the pen and the sticky note are left out */
  textOnly?: boolean;
}

const TOOLS: { id: Tool; icon: string; label: string }[] = [
  { id: 'hand', icon: 'hand', label: 'Read and scroll (no marking)' },
  { id: 'highlight', icon: 'highlighter', label: 'Highlighter' },
  { id: 'underline', icon: 'underline', label: 'Underline' },
  { id: 'strike', icon: 'strike', label: 'Strike through' },
  { id: 'pen', icon: 'pen', label: 'Pen: draw freely' },
  { id: 'note', icon: 'sticky', label: 'Sticky note' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser' },
];
const PALETTE_TITLE: Record<ColorTool, string> = {
  highlight: 'Highlighter colour',
  underline: 'Underline colour',
  strike: 'Strike-through colour',
  pen: 'Pen colour',
  note: 'Sticky note colour',
};
const MAX_CUSTOM = 12;
/** What each tool's colour looks like on the page (highlighters are kept light). */
const lookOf = (tool: ColorTool, color: string) => shownColor(tool === 'highlight' || tool === 'note' ? 'highlight' : 'ink', color);

export class ToolPanel {
  readonly el: HTMLElement;
  private fly: HTMLElement;
  private buttons = new Map<Tool, HTMLButtonElement>();
  private swatch: HTMLButtonElement;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private tool: Tool = 'hand';
  /** The tool the colour button belongs to (the last one that has a colour). */
  private colorTool: ColorTool = 'highlight';
  private mixing: { h: number; s: number; l: number } | null = null;
  private cleanups: (() => void)[] = [];
  private count: number;

  constructor(private o: Options) {
    const grip = h('button', { class: 'tools-grip', type: 'button', 'aria-label': 'Move the tool panel', title: 'Drag to move' }, icon('grip'));
    const items: HTMLElement[] = [grip];
    for (const t of TOOLS) {
      if (o.textOnly && (t.id === 'pen' || t.id === 'note')) continue;
      const b = h('button', { class: 'tool-btn', type: 'button', 'aria-label': t.label, title: t.label, 'aria-pressed': 'false', 'data-tool': t.id },
        icon(t.icon), isColorTool(t.id) ? h('i', { class: 'tool-ink' }) : null);
      b.onclick = () => {
        // Tapping the tool that is already on opens its colours.
        if (this.tool === t.id && isColorTool(t.id)) return this.toggleFly();
        this.closeFly();
        o.onTool(t.id);
      };
      this.buttons.set(t.id, b);
      items.push(b);
    }
    this.swatch = h('button', { class: 'tool-btn tools-color', type: 'button', 'aria-label': 'Colours', title: 'Colours', 'aria-expanded': 'false' }, h('span', { class: 'tools-swatch' }));
    this.swatch.onclick = () => this.toggleFly();
    this.undoBtn = h('button', { class: 'tool-btn', type: 'button', 'aria-label': 'Undo', title: 'Undo', disabled: true }, icon('undo'));
    this.redoBtn = h('button', { class: 'tool-btn', type: 'button', 'aria-label': 'Redo', title: 'Redo', disabled: true }, icon('redo'));
    this.undoBtn.onclick = () => o.onUndo();
    this.redoBtn.onclick = () => o.onRedo();
    const close = h('button', { class: 'tool-btn', type: 'button', 'aria-label': 'Hide the tool panel', title: 'Hide the tools' }, icon('close'));
    close.onclick = () => o.onClose();
    items.push(this.swatch, this.undoBtn, this.redoBtn, close);
    this.count = items.length;

    this.el = h('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Marking tools', hidden: true }, ...items);
    this.fly = h('div', { class: 'tools-fly', role: 'dialog', 'aria-label': 'Colours', hidden: true });
    o.host.append(this.el, this.fly);

    this.bindDrag(grip);
    const relayout = () => { if (!this.el.hidden) this.place(); };
    window.addEventListener('resize', relayout);
    this.cleanups.push(() => window.removeEventListener('resize', relayout));
    // A tap anywhere else closes the colours.
    const outside = (e: Event) => {
      if (this.fly.hidden || this.fly.contains(e.target as Node) || this.swatch.contains(e.target as Node)) return;
      const on = this.buttons.get(this.tool);
      if (on?.contains(e.target as Node)) return;
      this.closeFly();
    };
    document.addEventListener('pointerdown', outside, true);
    this.cleanups.push(() => document.removeEventListener('pointerdown', outside, true));
    this.cleanups.push(onSettings(() => this.paint()));
    this.paint();
  }

  destroy() {
    this.o.host.classList.remove('tools-left', 'tools-right');
    this.cleanups.forEach((c) => c());
    this.el.remove();
    this.fly.remove();
  }

  get isOpen() {
    return !this.el.hidden;
  }

  setOpen(open: boolean) {
    this.el.hidden = !open;
    if (open) this.place();
    else {
      this.closeFly();
      this.markSide();
    }
  }

  /** Tells the page which edge the panel sits against, so text can make room for it. */
  private markSide() {
    const r = this.el.getBoundingClientRect();
    const open = !this.el.hidden;
    this.o.host.classList.toggle('tools-left', open && r.left < 28);
    this.o.host.classList.toggle('tools-right', open && r.right > window.innerWidth - 28);
    this.o.host.style.setProperty('--tools-w', `${Math.round(r.width + 12)}px`);
  }

  setTool(tool: Tool) {
    this.tool = tool;
    if (isColorTool(tool)) this.colorTool = tool;
    for (const [id, b] of this.buttons) b.setAttribute('aria-pressed', String(id === tool));
    this.paint();
    if (!this.fly.hidden) {
      if (isColorTool(tool)) this.renderFly();
      else this.closeFly();
    }
  }

  setHistory(canUndo: boolean, canRedo: boolean) {
    this.undoBtn.disabled = !canUndo;
    this.redoBtn.disabled = !canRedo;
  }

  /** Shows each tool's own colour on its button. */
  private paint() {
    const colors = settings().toolColors;
    for (const [id, b] of this.buttons) {
      if (isColorTool(id)) b.style.setProperty('--c', lookOf(id, colors[id]));
    }
    this.swatch.style.setProperty('--c', lookOf(this.colorTool, colors[this.colorTool]));
    const light = this.colorTool === 'highlight' || this.colorTool === 'note';
    this.swatch.title = `${PALETTE_TITLE[this.colorTool]}: ${colorLabel(colors[this.colorTool], light)}`;
  }

  // ---------- position ----------

  private bounds() {
    // In full-screen reading the bars are hidden (and measure as nothing).
    const bar = document.querySelector('.topbar')?.getBoundingClientRect();
    const top = (bar ? Math.max(0, bar.bottom) : 72) + 8;
    const p = document.querySelector('.player')?.getBoundingClientRect();
    const player = p && p.height > 0 ? p.top : window.innerHeight - 72;
    return { top, bottom: Math.max(top + 120, player - 8), right: window.innerWidth - 8 };
  }

  /** Fits the panel again after the space around it changed. */
  refit() {
    if (!this.el.hidden) this.place();
  }

  /** Fits the panel on screen (more than one column when the screen is short) and puts it where it was left. */
  private place() {
    const b = this.bounds();
    const perColumn = Math.max(3, Math.floor((b.bottom - b.top - 12) / 52));
    const columns = Math.ceil(this.count / perColumn);
    this.el.style.gridTemplateRows = `repeat(${Math.ceil(this.count / columns)}, auto)`;
    const pos = settings().toolPos ?? { x: 0, y: 0.3 };
    const maxX = Math.max(8, b.right - this.el.offsetWidth);
    const maxY = Math.max(b.top, b.bottom - this.el.offsetHeight);
    this.el.style.left = `${Math.round(8 + (maxX - 8) * pos.x)}px`;
    this.el.style.top = `${Math.round(b.top + (maxY - b.top) * pos.y)}px`;
    if (!this.fly.hidden) this.placeFly();
    this.markSide();
  }

  private bindDrag(grip: HTMLElement) {
    let drag: { id: number; dx: number; dy: number } | null = null;
    grip.addEventListener('pointerdown', (e) => {
      const r = this.el.getBoundingClientRect();
      drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      grip.setPointerCapture(e.pointerId);
      this.closeFly();
      this.el.classList.add('dragging');
      e.preventDefault();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const b = this.bounds();
      const maxX = Math.max(8, b.right - this.el.offsetWidth);
      const maxY = Math.max(b.top, b.bottom - this.el.offsetHeight);
      this.el.style.left = `${Math.max(8, Math.min(maxX, e.clientX - drag.dx))}px`;
      this.el.style.top = `${Math.max(b.top, Math.min(maxY, e.clientY - drag.dy))}px`;
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      this.el.classList.remove('dragging');
      const b = this.bounds();
      const r = this.el.getBoundingClientRect();
      const maxX = Math.max(8, b.right - r.width);
      const maxY = Math.max(b.top, b.bottom - r.height);
      updateSettings({
        toolPos: {
          x: maxX > 8 ? Math.max(0, Math.min(1, (r.left - 8) / (maxX - 8))) : 0,
          y: maxY > b.top ? Math.max(0, Math.min(1, (r.top - b.top) / (maxY - b.top))) : 0,
        },
      });
      this.markSide();
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }

  // ---------- colours ----------

  private toggleFly() {
    if (this.fly.hidden) {
      this.mixing = null;
      this.renderFly();
    } else this.closeFly();
  }

  private closeFly() {
    this.fly.hidden = true;
    this.mixing = null;
    this.swatch.setAttribute('aria-expanded', 'false');
  }

  private setColor(color: string) {
    updateSettings({ toolColors: { ...settings().toolColors, [this.colorTool]: hexOf(color) } });
    // Choosing a colour means wanting to use it: switch that tool on.
    if (this.tool !== this.colorTool) this.o.onTool(this.colorTool);
  }

  private renderFly() {
    const tool = this.colorTool;
    const s = settings();
    const current = hexOf(s.toolColors[tool]);
    const light = tool === 'highlight' || tool === 'note';
    // Pen drawings are not told apart by colour; the other tools show what each colour stands for.
    const meanings = tool === 'pen' ? {} : s.colorMeanings;
    const dot = (css: string, name: string) => {
      const meaning = meanings[hexOf(css)];
      const label = meaning ? `${name}: ${meaning}` : name;
      const b = h('button', {
        class: 'ann-dot' + (hexOf(css) === current ? ' on' : ''), type: 'button', 'aria-label': label, title: label,
        style: `--c:${lookOf(tool, css)}`,
      });
      b.onclick = () => { this.setColor(css); this.closeFly(); };
      return b;
    };
    const presets = (light ? HIGHLIGHT_COLORS : INK_COLORS).map((c) => dot(c.css, c.label));
    const add = h('button', { class: 'ann-dot add', type: 'button', 'aria-label': 'Mix your own colour', title: 'Mix your own colour' }, icon('plus'));
    add.onclick = () => {
      this.mixing = { h: 210, s: 0.85, l: light ? 0.75 : 0.45 };
      this.renderFly();
    };
    const mine = s.customColors.map((c, i) => dot(c, `My colour ${i + 1}`));
    const parts: (HTMLElement | null)[] = [
      h('h3', {}, PALETTE_TITLE[tool]),
      h('div', { class: 'tools-dots' }, ...presets),
      h('h4', {}, 'Your own colours'),
      h('div', { class: 'tools-dots' }, ...mine, add),
    ];
    if (s.customColors.includes(current) && !this.mixing) {
      const drop = h('button', { class: 'btn small', type: 'button' }, icon('trash'), 'Remove this colour from my list');
      drop.onclick = () => {
        updateSettings({ customColors: settings().customColors.filter((c) => c !== current) });
        this.renderFly();
      };
      parts.push(drop);
    }
    if (this.mixing) parts.push(this.mixer(tool));

    if (tool !== 'pen' && !this.mixing) {
      const offered = [...(light ? HIGHLIGHT_COLORS : INK_COLORS).map((c) => c.css), ...s.customColors];
      parts.push(legend(offered.map((c) => ({ key: c, color: lookOf(tool, c) }))));
      const name = h('button', { class: 'btn small', type: 'button' }, icon('edit'), 'What the colours mean…');
      name.onclick = async () => {
        await openMeanings([{ key: current, color: lookOf(tool, current), name: colorLabel(current, light) }]);
        if (!this.fly.hidden) this.renderFly();
      };
      parts.push(name);
    }

    if (tool === 'pen') {
      const widths = PEN_WIDTHS.map((w, i) => {
        const b = h('button', {
          class: 'tools-width', type: 'button', 'aria-pressed': String(s.penWidth === w),
          'aria-label': ['Fine', 'Medium', 'Thick', 'Very thick'][i] + ' line',
        }, h('span', { style: `height:${Math.max(2, Math.round(w * 2))}px;background:${current}` }));
        b.onclick = () => { updateSettings({ penWidth: w }); this.renderFly(); };
        return b;
      });
      parts.push(h('h4', {}, 'Thickness'), h('div', { class: 'tools-widths' }, ...widths));
    }

    const finger = h('input', { type: 'checkbox' });
    finger.checked = s.fingerDraws;
    finger.onchange = () => updateSettings({ fingerDraws: finger.checked });
    parts.push(h('label', { class: 'tools-option' }, finger,
      h('span', {}, h('strong', {}, 'Mark with a finger too'), h('small', {}, 'Off: only the S Pen marks, fingers scroll. On: one finger marks, two fingers scroll.'))));

    this.fly.replaceChildren(...(parts.filter(Boolean) as HTMLElement[]));
    this.fly.hidden = false;
    this.swatch.setAttribute('aria-expanded', 'true');
    this.placeFly();
  }

  /** Three sliders for mixing any colour, with a live preview. */
  private mixer(tool: ColorTool): HTMLElement {
    const m = this.mixing!;
    const preview = h('span', { class: 'tools-preview' });
    const slider = (label: string, cls: string, min: number, max: number, value: number, set: (v: number) => void) => {
      const input = h('input', { type: 'range', class: `tools-slider ${cls}`, min, max, value, 'aria-label': label });
      input.oninput = () => { set(Number(input.value)); show(); };
      return h('label', { class: 'tools-mix-row' }, h('span', {}, label), input);
    };
    const light = slider('Light or dark', 'light', 12, 92, Math.round(m.l * 100), (v) => (m.l = v / 100));
    const strong = slider('Soft or strong', 'strong', 5, 100, Math.round(m.s * 100), (v) => (m.s = v / 100));
    const show = () => {
      const c = hslHex(m.h, m.s, m.l);
      preview.style.background = lookOf(tool, c);
      (light.querySelector('input') as HTMLElement).style.setProperty('--mid', hslHex(m.h, m.s, 0.5));
      (strong.querySelector('input') as HTMLElement).style.setProperty('--full', hslHex(m.h, 1, m.l));
      (strong.querySelector('input') as HTMLElement).style.setProperty('--none', hslHex(m.h, 0, m.l));
    };
    const use = h('button', { class: 'btn primary small', type: 'button' }, 'Use this colour');
    use.onclick = () => {
      const c = hslHex(m.h, m.s, m.l);
      const list = [...settings().customColors.filter((x) => x !== c), c].slice(-MAX_CUSTOM);
      updateSettings({ customColors: list });
      this.setColor(c);
      this.closeFly();
    };
    const cancel = h('button', { class: 'btn small', type: 'button' }, 'Cancel');
    cancel.onclick = () => { this.mixing = null; this.renderFly(); };
    const box = h('div', { class: 'tools-mix' },
      slider('Colour', 'hue', 0, 359, m.h, (v) => (m.h = v)), light, strong,
      h('div', { class: 'tools-mix-end' }, preview, cancel, use),
    );
    show();
    return box;
  }

  /** Beside the panel, on whichever side has room. */
  private placeFly() {
    const p = this.el.getBoundingClientRect();
    const b = this.bounds();
    const w = this.fly.offsetWidth;
    const ht = this.fly.offsetHeight;
    const rightSide = p.right + 8 + w <= window.innerWidth - 8 || p.left - 8 - w < 8;
    const left = rightSide ? p.right + 8 : p.left - 8 - w;
    const anchor = this.swatch.getBoundingClientRect();
    const top = Math.max(b.top, Math.min(b.bottom - ht, anchor.top + anchor.height / 2 - ht / 2));
    this.fly.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, left))}px`;
    this.fly.style.top = `${Math.max(8, top)}px`;
    this.fly.style.maxHeight = `${Math.max(200, window.innerHeight - 16)}px`;
  }
}

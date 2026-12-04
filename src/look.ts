// How the app looks while reading: the background ("paper") colour, and the
// font, size and spacing of the text view. Pure data and small helpers here;
// `applyLook` writes them to the page as CSS variables.
import { hexOf, rgbOf } from './colors';

export interface Paper {
  id: string;
  label: string;
  bg: string;
  text: string;
  accent: string;
  accentText: string;
  dark: boolean;
  /** a faint paper grain, like an e-reader screen */
  grain?: boolean;
}

/** Backgrounds that are easy on the eyes, from bright to dark. */
export const PAPERS: Paper[] = [
  { id: 'white', label: 'White', bg: '#ffffff', text: '#1d1d1f', accent: '#1f4e79', accentText: '#ffffff', dark: false },
  { id: 'paper', label: 'Paper', bg: '#efece3', text: '#2b2a27', accent: '#3f4f5e', accentText: '#ffffff', dark: false, grain: true },
  { id: 'cream', label: 'Cream', bg: '#fbf3dc', text: '#33302a', accent: '#7a5a16', accentText: '#ffffff', dark: false },
  { id: 'sepia', label: 'Sepia', bg: '#f0e2c4', text: '#4a3b2a', accent: '#8a5a2b', accentText: '#ffffff', dark: false },
  { id: 'green', label: 'Soft green', bg: '#d3e8d0', text: '#22301f', accent: '#2f6b3a', accentText: '#ffffff', dark: false },
  { id: 'grey', label: 'Grey', bg: '#d9d9d6', text: '#1f1f1f', accent: '#1f4e79', accentText: '#ffffff', dark: false },
  { id: 'dark', label: 'Dark', bg: '#1e1e21', text: '#d8d8dc', accent: '#7fb3e6', accentText: '#0d1b29', dark: true },
  { id: 'black', label: 'Black', bg: '#000000', text: '#c4c4c8', accent: '#7fb3e6', accentText: '#0d1b29', dark: true },
];

/** How bright a colour looks, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A background the reader mixed themselves: the text colour is chosen to suit it. */
export function customPaper(color: string): Paper {
  const bg = hexOf(color);
  const dark = luminance(bg) < 0.4;
  return {
    id: 'custom', label: 'My colour', bg, dark,
    text: dark ? '#dcdce0' : '#1d1d1f',
    accent: dark ? '#7fb3e6' : '#1f4e79',
    accentText: dark ? '#0d1b29' : '#ffffff',
  };
}

/** A line colour that stays visible on a dark background: dark inks are lightened. */
export function inkOnDark(color: string): string {
  let rgb: number[] = rgbOf(color);
  const lum = () => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  if (lum() >= 0.32) return hexOf(color);
  for (let i = 0; i < 12 && lum() < 0.45; i++) rgb = rgb.map((v) => v + (1 - v) * 0.2);
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');
}

/** The paper for a stored setting: 'auto' (follow the tablet) gives null. */
export function paperFor(value: string | null | undefined): Paper | null {
  if (!value || value === 'auto') return null;
  if (value.startsWith('#')) return customPaper(value);
  return PAPERS.find((p) => p.id === value) ?? null;
}

export type FontId = 'standard' | 'book' | 'clear' | 'dyslexic';
export const FONTS: { id: FontId; label: string; css: string }[] = [
  { id: 'standard', label: 'Standard', css: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { id: 'book', label: 'Book', css: "'Literata', Georgia, 'Times New Roman', serif" },
  { id: 'clear', label: 'Clear', css: "'Atkinson Hyperlegible', system-ui, sans-serif" },
  { id: 'dyslexic', label: 'Dyslexia', css: "'OpenDyslexic', 'Comic Sans MS', system-ui, sans-serif" },
];

export const FONT_SIZES = { min: 0.7, max: 2.4, step: 0.1 };
export const LINE_HEIGHTS: { value: number; label: string }[] = [
  { value: 1.45, label: 'Close' },
  { value: 1.7, label: 'Normal' },
  { value: 2.05, label: 'Wide' },
];
export type TextWidth = 'narrow' | 'medium' | 'wide';
export const TEXT_WIDTHS: { id: TextWidth; label: string; em: number }[] = [
  { id: 'narrow', label: 'Narrow', em: 32 },
  { id: 'medium', label: 'Medium', em: 46 },
  { id: 'wide', label: 'Wide', em: 64 },
];

export interface Look {
  paper: string;
  tintPages: boolean;
  font: FontId;
  fontSize: number;
  lineHeight: number;
  textWidth: TextWidth;
}

/** How many letters at the start of a word are made bold for bionic reading. */
export function bionicLength(letters: number): number {
  if (letters <= 3) return 1;
  if (letters === 4) return 2;
  return Math.ceil(letters * 0.45);
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** Splits text into pieces for bionic reading: [text, bold?] pairs that join back into the text. */
export function bionicPieces(text: string): [string, boolean][] {
  const out: [string, boolean][] = [];
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    const word = m[0];
    const start = m.index ?? 0;
    // Numbers are left as they are.
    if (!/\p{L}/u.test(word)) continue;
    if (start > at) out.push([text.slice(at, start), false]);
    const letters = [...word].length;
    const n = bionicLength(letters);
    // Count in whole letters, so an accent or emoji is never cut in two.
    const head = [...word].slice(0, n).join('');
    out.push([head, true]);
    if (head.length < word.length) out.push([word.slice(head.length), false]);
    at = start + word.length;
  }
  if (at < text.length) out.push([text.slice(at), false]);
  return out;
}

/** Writes the look to the page. Everything else follows through CSS. */
export function applyLook(look: Look, root: HTMLElement = document.documentElement) {
  const paper = paperFor(look.paper);
  const set = (name: string, value: string | null) => (value === null ? root.style.removeProperty(name) : root.style.setProperty(name, value));
  if (paper) {
    root.dataset.paper = paper.id;
    set('--bg', paper.bg);
    set('--text', paper.text);
    set('--accent', paper.accent);
    set('--accent-text', paper.accentText);
  } else {
    delete root.dataset.paper;
    for (const v of ['--bg', '--text', '--accent', '--accent-text']) set(v, null);
  }
  root.toggleAttribute('data-dark', !!paper?.dark);
  root.toggleAttribute('data-grain', !!paper?.grain);
  // PDF pages take the paper colour too (white paper leaves them as they are).
  const tint = !!paper && look.tintPages && paper.id !== 'white';
  root.toggleAttribute('data-tint', tint);
  set('--page-tint', tint ? paper!.bg : null);

  const font = FONTS.find((f) => f.id === look.font) ?? FONTS[0];
  set('--read-font', font.css);
  set('--read-size', String(Math.max(FONT_SIZES.min, Math.min(FONT_SIZES.max, look.fontSize || 1))));
  set('--read-line', String(look.lineHeight || 1.7));
  set('--read-width', `${(TEXT_WIDTHS.find((w) => w.id === look.textWidth) ?? TEXT_WIDTHS[1]).em}em`);

  // The colour of the tablet's status bar / browser bar follows the paper.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', paper ? paper.bg : '#1f4e79');
}

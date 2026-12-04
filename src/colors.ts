// Colours for marking tools. Marks store a plain "#rrggbb" colour, so any
// colour the user mixes works everywhere (page, text view, exported PDF).

export interface Swatch {
  css: string;
  label: string;
}

/** Light, marker-style colours for the highlighter. */
export const HIGHLIGHT_COLORS: Swatch[] = [
  { css: '#ffe45c', label: 'Yellow' },
  { css: '#c8f27a', label: 'Lime' },
  { css: '#9be28a', label: 'Green' },
  { css: '#8ce6cf', label: 'Mint' },
  { css: '#8ad7f5', label: 'Sky' },
  { css: '#8cc8ff', label: 'Blue' },
  { css: '#c4b5fd', label: 'Lavender' },
  { css: '#e5a8f7', label: 'Purple' },
  { css: '#ffa3cf', label: 'Pink' },
  { css: '#ff9d9d', label: 'Coral' },
  { css: '#ffbe6b', label: 'Orange' },
  { css: '#d4d4d8', label: 'Grey' },
];

/** Strong colours for underlining, striking through and the pen. */
export const INK_COLORS: Swatch[] = [
  { css: '#1d1d1f', label: 'Black' },
  { css: '#6b7280', label: 'Grey' },
  { css: '#d92d20', label: 'Red' },
  { css: '#f97316', label: 'Orange' },
  { css: '#eab308', label: 'Amber' },
  { css: '#16a34a', label: 'Green' },
  { css: '#0d9488', label: 'Teal' },
  { css: '#2563eb', label: 'Blue' },
  { css: '#1e3a8a', label: 'Navy' },
  { css: '#7c3aed', label: 'Purple' },
  { css: '#db2777', label: 'Pink' },
  { css: '#92400e', label: 'Brown' },
];

/** Colour names stored by the first version of highlighting. */
const LEGACY: Record<string, string> = {
  yellow: '#ffe45c', green: '#9be28a', blue: '#8cc8ff', pink: '#ffa3cf', orange: '#ffbe6b',
};

/** Any stored colour as "#rrggbb". */
export function hexOf(color: string | undefined | null): string {
  if (!color) return HIGHLIGHT_COLORS[0].css;
  const c = color.trim().toLowerCase();
  if (LEGACY[c]) return LEGACY[c];
  const m = /^#?([0-9a-f]{6})$/.exec(c);
  if (m) return '#' + m[1];
  const s = /^#?([0-9a-f]{3})$/.exec(c);
  if (s) return '#' + s[1].split('').map((x) => x + x).join('');
  return HIGHLIGHT_COLORS[0].css;
}

/** Red, green, blue as numbers from 0 to 1 (the form PDFs use). */
export function rgbOf(color: string): [number, number, number] {
  const h = hexOf(color);
  return [1, 3, 5].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1000) / 1000) as [number, number, number];
}

const toHex = (rgb: number[]) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');

function luminance([r, g, b]: number[]): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * A highlighter must stay light enough to read the text through it. Dark
 * colours are mixed with white until they are; light ones are left alone.
 */
export function markerHex(color: string): string {
  let rgb: number[] = rgbOf(color);
  for (let i = 0; i < 12 && luminance(rgb) < 0.62; i++) rgb = rgb.map((v) => v + (1 - v) * 0.25);
  return toHex(rgb);
}

/**
 * A readable name for a colour: the nearest preset's name. `light` says the
 * colour is used as a highlighter (so it is compared as it looks on the page).
 */
export function colorLabel(color: string, light = true): string {
  const h = light ? markerHex(color) : hexOf(color);
  const all = light ? HIGHLIGHT_COLORS : INK_COLORS;
  const exact = all.find((s) => s.css === h);
  if (exact) return exact.label;
  const [r, g, b] = rgbOf(h);
  let best = all[0];
  let bestD = Infinity;
  for (const s of all) {
    const [r2, g2, b2] = rgbOf(s.css);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestD) { bestD = d; best = s; }
  }
  return best.label;
}

/** A short identifier usable in CSS names, e.g. "ffe45c". */
export const colorKey = (color: string) => hexOf(color).slice(1);

/** Hue 0–360, saturation and lightness 0–1 → "#rrggbb". */
export function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return toHex([f(0), f(8), f(4)]);
}

/** The colours offered first in the small popup (the rest are behind "more"). */
export const QUICK_HIGHLIGHT = [0, 2, 5, 8, 10, 6].map((i) => HIGHLIGHT_COLORS[i]);
export const QUICK_INK = [0, 2, 7, 5, 3, 9].map((i) => INK_COLORS[i]);

/** What a mark of this kind looks like in this colour (highlighters are kept light). */
export const shownColor = (kind: string | undefined, color: string) =>
  kind === undefined || kind === 'highlight' ? markerHex(color) : hexOf(color);

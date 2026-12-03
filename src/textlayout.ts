// Pure functions that turn raw PDF text fragments into clean lines and
// paragraphs. Kept free of browser APIs so they can be unit tested.

export interface TItem {
  str: string;
  x: number;
  /** Baseline y in PDF space (grows upwards). */
  y: number;
  w: number;
  size: number;
  eol: boolean;
  /** 0 = sans-serif, 1 = serif, 2 = monospace (used to estimate letter widths) */
  font?: number;
}

/** One original text fragment of a line, kept so text can be mapped back to
 *  its place on the page (same units as the line: y grows upwards). */
export interface LinePart {
  text: string;
  x: number;
  y: number;
  w: number;
  size: number;
  font?: number;
}

export interface Line {
  text: string;
  x: number;
  y: number;
  size: number;
  right: number;
  parts?: LinePart[];
}

/** A stretch of paragraph text [s, e) and where it sits (units of the parts). */
export interface Run {
  s: number;
  e: number;
  x: number;
  y: number;
  w: number;
  size: number;
  font?: number;
}

export function cleanText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F�]/g, '')
    .replace(/[  -   　]/g, ' ');
}

export function itemsToLines(items: TItem[]): Line[] {
  const lines: Line[] = [];
  let cur: Line | null = null;
  let forceNew = false;

  for (const raw of items) {
    const str = cleanText(raw.str);
    if (str.trim() === '') {
      if (cur && str.length > 0 && !cur.text.endsWith(' ')) cur.text += ' ';
      if (raw.eol) forceNew = true;
      continue;
    }
    const size = raw.size > 0 ? raw.size : 10;
    const sameLine =
      cur !== null &&
      !forceNew &&
      Math.abs(raw.y - cur.y) < Math.max(cur.size, size) * 0.5 &&
      raw.x > cur.x - size; // jumping far left means a new line/column

    const part: LinePart = { text: str, x: raw.x, y: raw.y, w: raw.w, size, font: raw.font };
    if (sameLine && cur) {
      const gap = raw.x - cur.right;
      if (gap > size * 0.15 && !cur.text.endsWith(' ') && !str.startsWith(' ')) cur.text += ' ';
      cur.text += str;
      cur.right = Math.max(cur.right, raw.x + raw.w);
      cur.size = Math.max(cur.size, size);
      cur.parts!.push(part);
    } else {
      cur = { text: str, x: raw.x, y: raw.y, size, right: raw.x + raw.w, parts: [part] };
      lines.push(cur);
    }
    forceNew = raw.eol;
  }
  for (const l of lines) l.text = l.text.replace(/\s+/g, ' ').trim();
  return lines.filter((l) => l.text.length > 0);
}

const PAGE_NUMBER = /^(page\s*)?[\divxlcdm]{1,7}(\s*(of|\/)\s*\d+)?$/i;

function normalizeForRepeat(s: string): string {
  return s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

/**
 * Removes running headers/footers (text repeated at the top or bottom of
 * many pages) and bare page numbers.
 */
export function removeHeadersFooters(pages: Line[][], pageHeights?: number[]): Line[][] {
  // Candidates: up to two lines at the very top/bottom, and only if they sit
  // in the page margin (top/bottom 12%). Without page heights, only the
  // single outermost line at each end is considered.
  const edgeIdx = (lines: Line[], p: number): Set<number> => {
    const order = lines.map((l, i) => ({ y: l.y, i })).sort((a, b) => b.y - a.y);
    const s = new Set<number>();
    const H = pageHeights?.[p];
    if (!H) {
      if (order.length > 1) {
        s.add(order[0].i);
        s.add(order[order.length - 1].i);
      }
      return s;
    }
    order.slice(0, 2).forEach((o) => { if (o.y > H * 0.88) s.add(o.i); });
    order.slice(-2).forEach((o) => { if (o.y < H * 0.12) s.add(o.i); });
    return s;
  };
  const edges = pages.map((lines, p) => edgeIdx(lines, p));
  const counts = new Map<string, number>();
  pages.forEach((lines, p) => {
    const seen = new Set<string>();
    edges[p].forEach((i) => seen.add(normalizeForRepeat(lines[i].text)));
    seen.forEach((k) => counts.set(k, (counts.get(k) ?? 0) + 1));
  });
  const threshold = Math.max(3, Math.ceil(pages.length * 0.4));
  // Running headers/footers are set in body size or smaller; headings are
  // larger, so repeated large lines ("Chapter 1", "Chapter 2"…) are kept.
  const bodySize = median(pages.flat().map((l) => l.size)) || 10;

  return pages.map((lines, p) =>
    lines.filter((l, i) => {
      if (!edges[p].has(i)) return true;
      if (PAGE_NUMBER.test(l.text.trim())) return false;
      if (
        pages.length >= 3 &&
        l.size <= bodySize * 1.05 &&
        (counts.get(normalizeForRepeat(l.text)) ?? 0) >= threshold
      )
        return false;
      return true;
    }),
  );
}

/** Joins two wrapped lines, removing end-of-line hyphenation. */
export function joinLines(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  if (/­$/.test(a)) return a.slice(0, -1) + b;
  if (/\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
  return a + ' ' + b;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

const ENDS_SENTENCE = /[.!?:;"”’)\]]$/;

/** Groups lines into paragraphs using spacing, indentation and font size. */
export function linesToParagraphGroups(lines: Line[]): Line[][] {
  if (lines.length === 0) return [];
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i - 1].y - lines[i].y;
    if (g > 0 && g < lines[i].size * 3) gaps.push(g);
  }
  const lineGap = median(gaps) || lines[0].size * 1.2;
  const left = percentile(lines.map((l) => l.x), 0.1);
  const right = percentile(lines.map((l) => l.right), 0.9);
  const width = Math.max(1, right - left);

  // A page where many lines stop well short of the right margin is a list
  // (e.g. a table of contents). In prose only paragraph-final lines do.
  const shortLines = lines.filter((l) => l.right < right - width * 0.3).length;
  const listPage = lines.length >= 4 && shortLines / lines.length >= 0.4;

  const groups: Line[][] = [];
  let cur: Line[] = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const line = lines[i];
    const gap = prev.y - line.y;
    const ends = ENDS_SENTENCE.test(prev.text);
    let brk = false;
    if (gap <= 0) brk = ends; // jumped up: new column or block
    else if (gap > lineGap * 1.45) brk = true;
    else if (Math.abs(line.size - prev.size) > Math.max(line.size, prev.size) * 0.2) brk = true;
    else if (ends && prev.right < right - width * 0.15) brk = true;
    else if (ends && line.x > left + line.size * 0.8 && prev.x <= left + line.size * 0.5) brk = true;
    // Lists and tables of contents: every line is its own entry unless it
    // clearly continues the previous one (starts lower-case, or follows a
    // hyphen/comma).
    else if (listPage && /^[\p{Lu}\d•·▪◦‣–-]/u.test(line.text) && !/[-,–]$/.test(prev.text)) brk = true;

    if (brk) {
      groups.push(cur);
      cur = [line];
    } else {
      cur.push(line);
    }
  }
  groups.push(cur);
  return groups;
}

const groupText = (g: Line[]) => g.reduce((acc, l) => joinLines(acc, l.text), '').trim();

export function linesToParagraphs(lines: Line[]): string[] {
  return linesToParagraphGroups(lines).map(groupText).filter((p) => p.length > 0);
}

export interface ParaWithRuns {
  text: string;
  runs: Run[];
}

/**
 * Finds where each original fragment ended up inside the finished paragraph
 * text (after joining lines, removing hyphenation and tidying spaces), so
 * every stretch of text can be mapped back to its place on the page.
 */
export function alignRuns(text: string, group: Line[]): Run[] {
  const runs: Run[] = [];
  let cursor = 0;
  for (const line of group) {
    for (const part of line.parts ?? []) {
      const raw = part.text;
      let pt = raw.replace(/\s+/g, ' ').trim();
      if (!pt) continue;
      let idx = text.indexOf(pt, cursor);
      if (idx < 0 || idx - cursor > 3) {
        // A hyphen at the end of a line is dropped when the word is re-joined.
        const cut = pt.replace(/[-\u00AD]$/, '');
        const idx2 = cut && cut !== pt ? text.indexOf(cut, cursor) : -1;
        if (idx2 >= 0 && idx2 - cursor <= 3) {
          idx = idx2;
          pt = cut;
        } else continue;
      }
      // Leading/trailing spaces of the fragment are not part of the run.
      const lead = raw.length - raw.trimStart().length;
      const len = Math.max(1, raw.length);
      const used = Math.min(pt.length, len - lead);
      runs.push({
        s: idx,
        e: idx + pt.length,
        x: part.x + (part.w * lead) / len,
        y: part.y,
        w: (part.w * used) / len,
        size: part.size,
        font: part.font,
      });
      cursor = idx + pt.length;
    }
  }
  return runs;
}

export function linesToParagraphsWithRuns(lines: Line[]): ParaWithRuns[] {
  return linesToParagraphGroups(lines)
    .map((g) => {
      const text = groupText(g);
      return { text, runs: alignRuns(text, g) };
    })
    .filter((p) => p.text.length > 0);
}

/** Paragraphs from OCR output: blank lines separate paragraphs. */
export function ocrTextToParagraphs(text: string): string[] {
  return cleanText(text)
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .reduce((acc, l) => joinLines(acc, l), ''),
    )
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0 && !PAGE_NUMBER.test(p));
}

export interface OcrWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLine extends OcrWord {
  words?: OcrWord[];
}

function ocrLinesToLines(ocrLines: OcrLine[]): Line[] {
  const kept = ocrLines
    .map((l) => ({ ...l, text: cleanText(l.text).replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text.length > 0);
  if (kept.length === 0) return [];
  // OCR boxes vary with ascenders/descenders, so use one size for the page
  // (no heading detection by size) and measure from the box bottoms.
  const size = median(kept.map((l) => l.y1 - l.y0)) || 20;
  return kept.map((l) => ({
    text: l.text,
    x: l.x0,
    y: -l.y1,
    size,
    right: l.x1,
    // Word boxes (or the whole line) for mapping text back onto the page.
    parts: (l.words?.length ? l.words : [l]).map((w) => ({
      text: cleanText(w.text),
      x: w.x0,
      y: -w.y1,
      w: w.x1 - w.x0,
      size: w.y1 - w.y0,
      font: 1,
    })),
  }));
}

/**
 * Paragraphs from OCR line boxes (image coordinates, y grows downwards),
 * using the same spacing/indent rules as for real PDF text.
 */
export function ocrLinesToParagraphs(ocrLines: OcrLine[]): string[] {
  return linesToParagraphs(ocrLinesToLines(ocrLines)).filter((p) => !PAGE_NUMBER.test(p));
}

/** As above, with the position of each word (run units: image pixels, y = -bottom). */
export function ocrLinesToParagraphsWithRuns(ocrLines: OcrLine[]): ParaWithRuns[] {
  return linesToParagraphsWithRuns(ocrLinesToLines(ocrLines)).filter((p) => !PAGE_NUMBER.test(p.text));
}

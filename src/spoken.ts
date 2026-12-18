// What the voice says. Two things are decided here, and neither changes what
// is shown on the page:
//  - which paragraphs are left out when reading aloud (footnotes, reference
//    lists, tables, captions, contents and index pages), and
//  - how a sentence is tidied before it is spoken (citations in brackets
//    and footnote numbers removed, the reader's pronunciation fixes applied).
// Everything is worked out from the stored text and its positions, so the
// answer is the same every time a document is opened.
import { speakable, type TextModel } from './textmodel';
import { RUN_FIELDS, type DocText, type PageText } from './types';

export const KIND = { body: 0, footnote: 1, reference: 2, table: 3, caption: 4, contents: 5, running: 6 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];

export interface Layout {
  /** what each paragraph is (global paragraph index → a KIND value) */
  kind: Uint8Array;
  /** footnote numbers inside running text: paragraph → [start, end, start, end …] offsets */
  marks: Map<number, number[]>;
}

/** A word or name the voice gets wrong, and how it should sound. */
export interface Fix {
  from: string;
  to: string;
}

/** What is left out when reading aloud (true = left out), and the pronunciation fixes. */
export interface SpeechRules {
  /** footnotes, footnote numbers in the text, and reference lists */
  footnotes: boolean;
  /** tables and the captions of figures and tables */
  tables: boolean;
  /** citations in brackets, like (Smith, 2020) or [12] */
  citations: boolean;
  /** contents and index pages */
  contents: boolean;
  /** page numbers and the book or chapter name printed at the top or bottom of every page */
  running: boolean;
  fixes: Fix[];
}

export const NO_RULES: SpeechRules = { footnotes: false, tables: false, citations: false, contents: false, running: false, fixes: [] };

// ---------- what each paragraph is ----------

interface Metric {
  /** type size (height of its text boxes), averaged over its letters */
  size: number;
  top: number;
  lines: number;
  /** lines that have at least one wide gap (two or more columns) */
  gapLines: number;
  /** the most wide gaps on one line */
  maxGaps: number;
  /** lowest edge of its text */
  bottom: number;
}

function pageMetrics(pg: PageText): Map<number, Metric> {
  const out = new Map<number, Metric>();
  const r = pg.runs;
  if (!r) return out;
  const byPara = new Map<number, number[]>();
  for (let i = 0; i + RUN_FIELDS <= r.length; i += RUN_FIELDS) {
    const list = byPara.get(r[i]);
    if (list) list.push(i);
    else byPara.set(r[i], [i]);
  }
  for (const [local, list] of byPara) {
    let chars = 0;
    let sum = 0;
    let top = Infinity;
    let bottom = -Infinity;
    for (const i of list) {
      const n = Math.max(1, r[i + 2] - r[i + 1]);
      const hgt = r[i + 6];
      if (!(hgt > 0)) continue;
      chars += n;
      sum += hgt * n;
      top = Math.min(top, r[i + 4]);
      bottom = Math.max(bottom, r[i + 4] + hgt);
    }
    if (chars === 0) continue;
    const size = sum / chars;
    // Runs on the same line, left to right; a gap much wider than a space separates columns.
    const sorted = [...list].sort((a, b) => r[a + 4] - r[b + 4] || r[a + 3] - r[b + 3]);
    let lines = 0;
    let gapLines = 0;
    let maxGaps = 0;
    let lineTop = -Infinity;
    let row: number[] = [];
    const endRow = () => {
      if (row.length === 0) return;
      lines++;
      row.sort((a, b) => r[a + 3] - r[b + 3]);
      let gaps = 0;
      for (let k = 1; k < row.length; k++) {
        const gap = r[row[k] + 3] - (r[row[k - 1] + 3] + r[row[k - 1] + 5]);
        if (gap > size * 2) gaps++;
      }
      if (gaps > 0) gapLines++;
      maxGaps = Math.max(maxGaps, gaps);
      row = [];
    };
    for (const i of sorted) {
      if (Math.abs(r[i + 4] - lineTop) > size * 0.5) {
        endRow();
        lineTop = r[i + 4];
      }
      row.push(i);
    }
    endRow();
    out.set(local, { size, top, lines, gapLines, maxGaps, bottom });
  }
  return out;
}

interface PageLine { para: number; text: string }

/**
 * The lines of a page as they are printed. A contents page with dot leaders
 * is usually joined into one long paragraph, so its entries are only visible
 * line by line.
 */
function pageLines(pg: PageText, metrics: Map<number, Metric> | null): PageLine[] {
  const out: PageLine[] = [];
  const r = pg.runs;
  if (!r || !metrics) {
    pg.paragraphs.forEach((t, para) => { if (t.trim()) out.push({ para, text: t.trim() }); });
    return out;
  }
  const byPara = new Map<number, number[]>();
  for (let i = 0; i + RUN_FIELDS <= r.length; i += RUN_FIELDS) {
    const list = byPara.get(r[i]);
    if (list) list.push(i);
    else byPara.set(r[i], [i]);
  }
  pg.paragraphs.forEach((t, para) => {
    if (!t.trim()) return;
    const list = byPara.get(para);
    const size = metrics.get(para)?.size ?? 0;
    if (!list || !(size > 0)) { out.push({ para, text: t.trim() }); return; }
    list.sort((a, b) => r[a + 1] - r[b + 1]);
    let from = 0;
    let top = r[list[0] + 4];
    for (const i of list) {
      // A new line starts lower down (a raised note number does not start one).
      if (r[i + 4] - top > size * 0.6 && r[i + 1] > from) {
        const text = t.slice(from, r[i + 1]).trim();
        if (text) out.push({ para, text });
        from = r[i + 1];
      }
      if (r[i + 6] >= size * 0.85 || r[i + 4] - top > size * 0.6) top = r[i + 4];
    }
    const text = t.slice(from).trim();
    if (text) out.push({ para, text });
  });
  return out;
}

const NUMERIC = /^[([\-–−+]?[$€£¥R]?\d[\d.,'’]*(?:%|bn|m|k|x)?[)\]]?[.,;:]?$/i;
const PLACEHOLDER = /^(?:[-–—]+|n\/?a)$/i;
const ENDS_LIKE_PROSE = /[.!?]["”’)]?$/;
const REF_HEAD = /^(?:(?:\d{1,2}|[ivxlc]{1,5})[.)]?\s+)?(references|reference list|list of references|bibliography|works cited|literature cited|sources consulted|references and notes|notes and references|endnotes|notes)\.?:?$/i;
const SECTION_HEAD = /^(?:(chapter|part|section|appendix|annex(?:ure)?|schedule)\s+\S{1,7}\b.*|appendix|appendices|glossary|index|acknowledge?ments|about the authors?|contents|table of contents)$/i;
const CAPTION = /^(?:figure|fig\.?|table|chart|graph|exhibit|diagram|illustration|plate|map|image|photo(?:graph)?|scheme|box|panel)\s*(?:\d{1,3}(?:[.\-–]\d{1,3})*[a-z]?|[A-Z]\d{0,2}|[IVXLC]{1,6})\s*(?:[.:–—|]|-\s|$)/i;
const CAPTION_LOOSE = /^(?:Figure|Fig\.?|Table|Chart|Graph|Exhibit|Diagram)\s+\d{1,3}(?:[.\-–]\d{1,3})*[a-z]?\s+\p{Lu}/u;
const SOURCE_LINE = /^(?:sources?|notes?|data)\s*:/i;
const FOOT_MARK = /^(?:\(?\d{1,3}[.)]?\s+\S|\d{1,3}[\p{Lu}"“‘(]|\[\d{1,3}\]|[*†‡§¶]+\s?\S)/u;
const CONTENTS_HEAD = /^(?:table of contents|contents|list of (?:figures|tables|illustrations|abbreviations|exhibits|charts))$/i;
const INDEX_HEAD = /^(?:index|subject index|general index|index of (?:names|subjects|terms))$/i;
const LEADERS = /[.·•_]{4,}|…{2,}|(?:\. ){3,}/;
const ENTRY = /\p{L}.*?(?:\s*[.·•_…]{2,}\s*|\s+)(\d{1,4}|[ivxlc]{1,7})$/iu;
const INDEX_ENTRY = /\p{L}.*?[,\s]\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?)*\.?$/u;

const LABEL_ONLY = /^(?:chapter|part|section|appendix|lesson|unit|module|day|week|question|exercise|problem|case|step)\s+(?:\d{1,3}|[ivxlc]{1,5}|[a-z])\.?$/i;
const ROMAN = /^(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;
const BARE_PAGE_NUMBER = /^(?:(?:page|p\.?|pg\.?)\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:of|\/)\s*\d{1,4})?$/i;

/**
 * What a page header or footer is "the same as" on other pages: the page number
 * (digits or a roman numeral at either end) does not count.
 */
export function runningKey(text: string): string {
  const words = text.toLowerCase().replace(/[|•·\u2013\u2014]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  const num = (w: string) => /^\d{1,4}$/.test(w) || (w.length <= 7 && ROMAN.test(w) && w !== 'mix' && w !== 'dim');
  if (words.length > 1 && num(words[0])) words[0] = '#';
  if (words.length > 1 && num(words[words.length - 1])) words[words.length - 1] = '#';
  return words.join(' ').replace(/\d+/g, '#');
}

/**
 * Page numbers and the lines printed at the top or foot of many pages (the
 * book's name, the chapter's name). Only paragraphs that sit entirely in the
 * margin of their page count.
 */
function findRunning(doc: DocText, metrics: (Map<number, Metric> | null)[], body: number): Set<string> {
  const found = new Map<string, { at: string[]; pages: Set<number> }>();
  const bare = new Set<string>();
  doc.pages.forEach((pg, pi) => {
    const m = metrics[pi];
    const H = pg.h;
    if (!m || !H) return;
    m.forEach((v, local) => {
      const t = (pg.paragraphs[local] ?? '').trim();
      if (!t || t.length > 160) return;
      const inBand = v.bottom <= H * 0.11 || v.top >= H * 0.89;
      if (!inBand || (body > 0 && v.size > body * 1.3)) return;
      if (LABEL_ONLY.test(t)) return; // "Chapter 3" alone at the top of a page is a heading, not a repeated line
      const at = `${pi}:${local}`;
      if (BARE_PAGE_NUMBER.test(t) && (/\d/.test(t) || ROMAN.test(t.replace(/^(?:page|p\.?|pg\.?)\s*/i, '')))) { bare.add(at); return; }
      const key = runningKey(t);
      if (!/\p{L}/u.test(key)) { bare.add(at); return; }
      const e = found.get(key) ?? { at: [], pages: new Set<number>() };
      e.at.push(at);
      e.pages.add(pi);
      found.set(key, e);
    });
  });
  const out = new Set<string>(bare);
  for (const e of found.values()) if (e.pages.size >= 3) for (const a of e.at) out.add(a);
  return out;
}

const REAL_SHORT = /^(?:a|i|of|to|in|on|at|by|is|it|an|as|or|if|we|he|be|do|no|so|up|us|my|me|am|go|oh|ok|mr|mrs|ms|dr|st|jr|sr|vs)$/i;

/**
 * Text read from a picture (a cover, a logo, a photo) comes out as nonsense such
 * as "\\ fom BF A SEE N F v or rat TT | hs": few words, and many of them
 * stray letters. A short real page ("Dear John, …") is not like that.
 */
export function looksLikeScanNonsense(text: string): boolean {
  const words = text.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 40 || words.length < 6) return false;
  const bad = words.filter((w) => (w.length <= 2 && !REAL_SHORT.test(w)) || (w.length <= 3 && !/[aeiouyAEIOUY]/.test(w))).length;
  return bad / words.length >= 0.3;
}

/** Works out what each paragraph of a document is. */
export function classify(doc: DocText, model: TextModel): Layout {
  const total = model.paras.length;
  const kind = new Uint8Array(total);
  const marks = new Map<number, number[]>();

  // The size most of the text is set in.
  const metrics: (Map<number, Metric> | null)[] = [];
  const sizeChars = new Map<number, number>();
  for (const pg of doc.pages) {
    const m = pg.runs && !pg.ocr ? pageMetrics(pg) : null;
    metrics.push(m);
    if (!m) continue;
    m.forEach((v, local) => {
      const k = Math.round(v.size * 2);
      sizeChars.set(k, (sizeChars.get(k) ?? 0) + (pg.paragraphs[local]?.length ?? 0));
    });
  }
  let body = 0;
  let most = 0;
  for (const [k, n] of sizeChars) if (n > most) { most = n; body = k / 2; }

  const running = findRunning(doc, metrics, body);
  const pageCount = doc.pages.length;
  let base = 0;
  let prevContents = false;
  let prevIndex = false;
  let inRefs = false;
  let prevFoot = false;

  doc.pages.forEach((pg, pi) => {
    const m = metrics[pi];
    const n = pg.paragraphs.length;
    const text = (l: number) => pg.paragraphs[l].trim();
    const g = (l: number) => base + l;
    const locals: number[] = [];
    for (let l = 0; l < n; l++) if (text(l).length > 0) locals.push(l);

    // ----- page numbers and headings repeated on every page -----
    for (const l of locals) if (running.has(`${pi}:${l}`)) kind[g(l)] = KIND.running;
    // A scanned cover: the text view shows the picture, and what the scan
    // "read" from it is mostly nonsense, so the voice leaves it out.
    if (pg.ocr && pi < 5 && looksLikeScanNonsense(pg.paragraphs.join(' '))) {
      for (const l of locals) kind[g(l)] = KIND.running;
    }

    // ----- contents and index pages -----
    const head = locals.find((l) => CONTENTS_HEAD.test(text(l).replace(/[.:]$/, '')));
    const indexHead = locals.find((l) => INDEX_HEAD.test(text(l).replace(/[.:]$/, '')));
    const lines = pageLines(pg, m);
    const entries = lines.filter((l) => l.text.length <= 160 && ENTRY.test(l.text));
    const leaders = lines.filter((l) => LEADERS.test(l.text)).length;
    const numbers = entries.map((l) => Number(ENTRY.exec(l.text)![1])).filter((v) => Number.isFinite(v));
    let steps = 0;
    for (let k = 1; k < numbers.length; k++) if (numbers[k] >= numbers[k - 1]) steps++;
    const ascending = numbers.length >= 4 && steps / (numbers.length - 1) >= 0.8;
    const early = pi < Math.max(12, pageCount * 0.15);
    const isContents = entries.length >= 4 && entries.length / lines.length >= 0.5
      && (head !== undefined || leaders >= 3 || prevContents || (ascending && early));
    const indexEntries = lines.filter((l) => l.text.length <= 110 && INDEX_ENTRY.test(l.text));
    const isIndex = !isContents && (indexHead !== undefined || prevIndex) && pi >= pageCount * 0.5
      && indexEntries.length >= 4 && indexEntries.length / lines.length >= 0.5;
    if (isContents || isIndex) {
      // A paragraph belongs to the list when at least half of its lines are entries.
      const all = new Map<number, number>();
      const listed = new Map<number, number>();
      for (const l of lines) all.set(l.para, (all.get(l.para) ?? 0) + 1);
      for (const l of isContents ? entries : indexEntries) listed.set(l.para, (listed.get(l.para) ?? 0) + 1);
      for (const l of locals) {
        const t = text(l);
        if ((listed.get(l) ?? 0) * 2 >= (all.get(l) ?? 1) || l === head || l === indexHead || (t.length <= 80 && !ENDS_LIKE_PROSE.test(t))) kind[g(l)] = KIND.contents;
      }
    }
    prevContents = isContents;
    prevIndex = isIndex;

    // ----- reference lists: from their heading to the next heading -----
    for (const l of locals) {
      if (kind[g(l)] !== KIND.body) continue;
      const t = text(l);
      const size = m?.get(l)?.size ?? 0;
      const big = body > 0 && size >= body * 1.12 && t.length <= 90 && !ENDS_LIKE_PROSE.test(t);
      const refHead = t.length <= 40 && REF_HEAD.exec(t);
      if (refHead) {
        // It only counts when what follows looks like a list of sources or notes.
        const notes = /^(?:end)?notes$/i.test(refHead[1]);
        let like = 0;
        let seen = 0;
        outer:
        for (let p = pi; p < pageCount && seen < 6; p++) {
          const paras = doc.pages[p].paragraphs;
          for (let k = p === pi ? l + 1 : 0; k < paras.length && seen < 6; k++) {
            const u = paras[k].trim();
            if (!u) continue;
            seen++;
            if (notes ? /^\(?\[?\d{1,3}[.)\]]?\s/.test(u) : /\b(?:1[5-9]|20)\d{2}[a-z]?\b/.test(u) || /^\[?\d{1,3}[.\]]/.test(u)) like++;
            if (seen >= 6) break outer;
          }
        }
        inRefs = like >= Math.min(2, seen) && seen > 0;
        if (inRefs) kind[g(l)] = KIND.reference;
        continue;
      }
      if (inRefs) {
        if (big || (t.length <= 90 && SECTION_HEAD.test(t.replace(/[.:]$/, '')))) inRefs = false;
        else kind[g(l)] = KIND.reference;
      }
    }

    // ----- footnotes: the block of small type at the foot of the page -----
    let foot = false;
    if (m && body > 0 && pg.h) {
      const H = pg.h;
      const free = locals.filter((l) => kind[g(l)] === KIND.body && m.has(l));
      // A short line at the very bottom (a page footer that was kept) is not part of the notes.
      let end = free.length;
      while (end > 0 && m.get(free[end - 1])!.top > H * 0.92 && text(free[end - 1]).length <= 80 && m.get(free[end - 1])!.size > body * 0.93) end--;
      let k = end;
      while (k > 0 && m.get(free[k - 1])!.size <= body * 0.93) k--;
      // The first note starts with its number or sign, unless the page before ended inside a note.
      if (!prevFoot) while (k < end && !FOOT_MARK.test(text(free[k]))) k++;
      const block = free.slice(k, end);
      if (block.length > 0 && k > 0 && m.get(block[0])!.top >= H * 0.35) {
        for (const l of block) kind[g(l)] = KIND.footnote;
        foot = true;
      }
    }
    prevFoot = foot;

    // ----- captions of figures and tables -----
    for (const l of locals) {
      if (kind[g(l)] !== KIND.body) continue;
      const t = text(l);
      if (t.length <= 400 && (CAPTION.test(t) || (t.length <= 160 && CAPTION_LOOSE.test(t) && !ENDS_LIKE_PROSE.test(t)))) kind[g(l)] = KIND.caption;
    }

    // ----- tables -----
    const strong = new Set<number>();
    const weak = new Set<number>();
    for (const l of locals) {
      if (kind[g(l)] !== KIND.body) continue;
      const t = text(l);
      if (t.length > 900) continue;
      const tokens = t.split(/\s+/);
      const num = tokens.filter((x) => NUMERIC.test(x) || PLACEHOLDER.test(x)).length;
      const words = tokens.filter((x) => /^\p{Ll}{2,}[,;]?$/u.test(x)).length;
      const prose = ENDS_LIKE_PROSE.test(t) && words >= 5;
      const mm = m?.get(l);
      const a = tokens.length >= 3 && num / tokens.length >= 0.6;
      const a2 = tokens.length >= 4 && num / tokens.length >= 0.4 && !prose && !!mm && mm.gapLines >= 1;
      const b = !!mm && mm.lines >= 2 && mm.gapLines / mm.lines >= 0.6 && num >= 2 && !prose;
      if (a || a2 || b) strong.add(l);
      else if (mm && mm.maxGaps >= 2 && t.length <= 200 && !prose) weak.add(l);
    }
    const at = (l: number) => locals.indexOf(l);
    for (const l of locals) {
      if (kind[g(l)] !== KIND.body) continue;
      const i = at(l);
      const before = locals[i - 1];
      const after = locals[i + 1];
      const near = (x: number | undefined) => x !== undefined && (strong.has(x) || weak.has(x));
      const t = text(l);
      if (strong.has(l) || (weak.has(l) && (near(before) || near(after)))
        || (t.length <= 120 && !ENDS_LIKE_PROSE.test(t) && before !== undefined && after !== undefined && strong.has(before) && strong.has(after))) {
        kind[g(l)] = KIND.table;
      }
    }
    // "Source: …" and "Note: …" lines under a table or figure belong to it.
    for (const l of locals) {
      if (kind[g(l)] !== KIND.body) continue;
      const t = text(l);
      if (t.length > 300 || !SOURCE_LINE.test(t)) continue;
      const i = at(l);
      const near = [locals[i - 1], locals[i - 2], locals[i + 1]].some((x) => x !== undefined && (kind[g(x)] === KIND.table || kind[g(x)] === KIND.caption));
      if (near) kind[g(l)] = KIND.caption;
    }

    // ----- footnote numbers in the running text (small raised digits right after a word) -----
    if (m && pg.runs) {
      const r = pg.runs;
      let prev = -1;
      for (let i = 0; i + RUN_FIELDS <= r.length; i += RUN_FIELDS) {
        const local = r[i];
        const para = pg.paragraphs[local] ?? '';
        const s = r[i + 1];
        const e = r[i + 2];
        const main = m.get(local)?.size ?? 0;
        const same = prev >= 0 && r[prev] === local;
        if (main > 0 && s > 0 && e - s <= 3 && r[i + 6] <= main * 0.82 && same
          && /^(?:\d{1,3}|[*†‡])$/.test(para.slice(s, e))
          && /[\p{L}.,;:!?"”’)\]]/u.test(para[s - 1] ?? ' ')
          && !/[\p{L}\p{N}]/u.test(para[e] ?? ' ')
          // raised, not lowered: its top is level with (or above) the text before it
          && r[i + 4] <= r[prev + 4] + r[prev + 6] * 0.2) {
          const list = marks.get(g(local));
          if (list) list.push(s, e);
          else marks.set(g(local), [s, e]);
        }
        prev = i;
      }
    }

    base += n;
  });
  return { kind, marks };
}

/** A layout in which everything is ordinary text. */
export function plainLayout(model: TextModel): Layout {
  return { kind: new Uint8Array(model.paras.length), marks: new Map() };
}

// ---------- tidying a sentence for the voice ----------

/** Text that remembers where each of its letters came from in the original. */
class Mapped {
  constructor(public text: string, public s: number[], public e: number[]) {}

  static of(text: string): Mapped {
    const s = new Array<number>(text.length);
    const e = new Array<number>(text.length);
    for (let i = 0; i < text.length; i++) { s[i] = i; e[i] = i + 1; }
    return new Mapped(text, s, e);
  }

  /** Like String.replace with a global pattern; replaced letters point at everything they replace. */
  replace(re: RegExp, to: string | ((m: RegExpExecArray) => string | null)): Mapped {
    re.lastIndex = 0;
    let out = '';
    const s: number[] = [];
    const e: number[] = [];
    let at = 0;
    let m: RegExpExecArray | null;
    let changed = false;
    const copy = (a: number, b: number) => {
      out += this.text.slice(a, b);
      for (let i = a; i < b; i++) { s.push(this.s[i]); e.push(this.e[i]); }
    };
    while ((m = re.exec(this.text))) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      const rep = typeof to === 'string' ? to : to(m);
      if (rep === null) continue;
      const a = m.index;
      const b = a + m[0].length;
      copy(at, a);
      out += rep;
      for (let i = 0; i < rep.length; i++) { s.push(this.s[a]); e.push(this.e[b - 1]); }
      at = b;
      changed = true;
    }
    if (!changed) return this;
    copy(at, this.text.length);
    return new Mapped(out, s, e);
  }

  /** Removes the stretch [a, b) of the original text. */
  cut(ranges: number[]): Mapped {
    if (ranges.length === 0) return this;
    let out = '';
    const s: number[] = [];
    const e: number[] = [];
    for (let i = 0; i < this.text.length; i++) {
      let gone = false;
      for (let k = 0; k + 1 < ranges.length; k += 2) if (this.s[i] >= ranges[k] && this.e[i] <= ranges[k + 1]) { gone = true; break; }
      if (gone) continue;
      out += this.text[i];
      s.push(this.s[i]);
      e.push(this.e[i]);
    }
    return new Mapped(out, s, e);
  }

  trim(): Mapped {
    const a = this.text.length - this.text.trimStart().length;
    const b = this.text.trimEnd().length;
    if (a === 0 && b === this.text.length) return this;
    return new Mapped(this.text.slice(a, Math.max(a, b)), this.s.slice(a, Math.max(a, b)), this.e.slice(a, Math.max(a, b)));
  }
}

const YEAR = String.raw`(?:1[5-9]\d{2}|20\d{2})[a-z]?`;
const NAME = String.raw`(?:\p{Lu}[\p{L}'’\-]*\.?|and|&|et\s+al\.?|van|von|de|der|den|du|la|le|di|da|dos)`;
const PAGES = String.raw`(?:\s*[,:]\s*(?:pp?\.?\s*)?\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?)*)?`;
const LEAD_IN = String.raw`(?:(?:see\s+also|see|cf\.?|e\.g\.,?|i\.e\.,?|for\s+example,?|compare)\s+)?`;
const AUTHOR_YEAR = `${LEAD_IN}${NAME}(?:[\\s,]+${NAME})*[\\s,]+${YEAR}(?:\\s*,\\s*${YEAR})*${PAGES}`;
const YEAR_ONLY = `${YEAR}(?:\\s*,\\s*${YEAR})*${PAGES}`;
/** (Smith, 2020) · (Smith and Jones 2019; Lee et al., 2021, p. 4) · [Smith 2020] */
const CITE_NAMED = new RegExp(`\\s*[(\\[]${AUTHOR_YEAR}(?:\\s*;\\s*(?:${AUTHOR_YEAR}|${YEAR_ONLY}))*[)\\]]`, 'gu');
/** Smith (2020): the year in brackets right after a name */
const CITE_YEAR = new RegExp(`(?<=\\p{Lu}[\\p{L}'’\\-]+|\\bal\\.)\\s*\\(${YEAR_ONLY}\\)`, 'gu');
/** [12] · [3, 4] · [5–7] */
const CITE_NUMBER = /\s*\[\d{1,3}(?:\s*[-–,;]\s*\d{1,3})*\]/g;
const CITE_IBID = /\s*\((?:ibid\.?|op\.?\s*cit\.?|loc\.?\s*cit\.?)(?:[,:]?\s*(?:pp?\.?\s*)?\d{1,4}(?:\s*[-–]\s*\d{1,4})?)?\)/gi;

/** (see Table 3.2) · (Figure 4) · (Chapter 5) · (see pages 12–14) · [Exhibit B] */
const caseless = (list: string[]) => '(?:' + list.map((w) => (/^[A-Z]/.test(w) ? `[${w[0]}${w[0].toLowerCase()}]${w.slice(1)}` : w)).join('|') + ')';
/** Things that are cited as references wherever they stand in brackets: "(Figure 4)". */
const WHAT = caseless(['Figures?', 'Figs?\\.?', 'Tables?', 'Exhibits?', 'Charts?', 'Chapters?', 'Ch\\.', 'Sections?', 'Appendi(?:x|ces)', 'Pages?', 'pp?\\.', 'Equations?', 'Eq\\.', 'Illustrations?', 'Diagrams?']);
/** Words that are also ordinary labels ("(Step 1)", "(Example 3)"): only with "see …" in front. */
const WHAT_SOFT = caseless(['Boxes', 'Box', 'Parts?', 'Steps?', 'Photos?', 'Maps?', 'Examples?', 'Cases?']);
const WHICH = String.raw`(?:\d[\d.]*[a-z]?|[A-Z]\d{0,2}(?![\p{L}])|[IVXLC]{1,5}(?![\p{L}]))`;
const REF_WORDS = String.raw`(?:see|see\s+also|also\s+see|refer\s+to|cf\.?|compare|as\s+(?:shown|seen|discussed|described|noted|explained)\s+in|shown\s+in|discussed\s+in|described\s+in|e\.g\.,?)\s+`;
const REF_TAIL = String.raw`(?:\s+(?:for\s+(?:more\s+)?(?:details?|information|a\s+(?:full\s+)?discussion)|below|above|earlier|later|on\s+page\s+\d{1,4}))?`;
function crossRef(what: string, leadRequired: boolean): RegExp {
  const lead = leadRequired ? REF_WORDS : `(?:${REF_WORDS})?`;
  const item = String.raw`${what}\s*${WHICH}(?:\s*(?:[-–]|to)\s*${WHICH})?`;
  return new RegExp(String.raw`\s*[(\[]\s*${lead}${item}(?:\s*(?:,|;|and|&)\s*(?:${what}\s*)?${WHICH}(?:\s*(?:[-–]|to)\s*${WHICH})?)*${REF_TAIL}\s*[)\]]`, 'gu');
}
const CITE_CROSS = crossRef(WHAT, false);
const CITE_CROSS_SOFT = crossRef(WHAT_SOFT, true);

/** Removes citations and "(see Table 3)" style references in brackets from a sentence. */
function withoutCitations(t: Mapped): Mapped {
  return t.replace(CITE_NAMED, '').replace(CITE_YEAR, '').replace(CITE_NUMBER, '').replace(CITE_IBID, '').replace(CITE_CROSS, '').replace(CITE_CROSS_SOFT, '');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One pattern for all pronunciation fixes: whole words, any capitals. */
function fixPattern(fixes: Fix[]): { re: RegExp; to: Map<string, string> } | null {
  const to = new Map<string, string>();
  for (const f of fixes) {
    const from = f.from.replace(/\s+/g, ' ').trim().toLowerCase();
    const say = f.to.replace(/\s+/g, ' ').trim();
    if (from && say && !to.has(from)) to.set(from, say);
  }
  if (to.size === 0) return null;
  const words = [...to.keys()].sort((a, b) => b.length - a.length).map((w) => escapeRe(w).replace(/ /g, '\\s+'));
  return { re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{N}])`, 'giu'), to };
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const HAS_SPEECH = /[\p{L}\p{N}]/u;

interface Entry {
  text: string;
  s: number[];
  e: number[];
  key: string;
}

/** Nothing is said. Its fingerprint differs from every spoken sentence, so audio is made when that changes. */
const EMPTY: Entry = { text: '', s: [], e: [], key: '-' };

const REASON: Record<number, string> = {
  [KIND.footnote]: 'a footnote',
  [KIND.reference]: 'the list of references',
  [KIND.table]: 'a table',
  [KIND.caption]: 'a caption',
  [KIND.contents]: 'a contents or index page',
  [KIND.running]: 'a page number or a heading repeated on every page',
};

/**
 * The spoken version of a document: for every sentence, what the voice says
 * (possibly nothing) and where each spoken word sits in the sentence.
 */
export class Spoken {
  private cache = new Map<number, Entry>();
  private fix: ReturnType<typeof fixPattern> = null;
  /** paragraphs the reader asked to hear although they are normally left out */
  private forced = new Set<number>();
  private sums: Float64Array | null = null;
  private rules: SpeechRules = NO_RULES;
  /** goes up whenever what is spoken changes */
  version = 0;

  constructor(readonly model: TextModel, private layout: Layout = plainLayout(model), rules: SpeechRules = NO_RULES) {
    this.setRules(rules);
  }

  setRules(rules: SpeechRules) {
    this.rules = { ...rules, fixes: rules.fixes.map((f) => ({ ...f })) };
    this.fix = fixPattern(this.rules.fixes);
    this.cache.clear();
    this.sums = null;
    this.version++;
  }

  private kindOf(i: number): number {
    const s = this.model.sentences[i];
    return s ? this.layout.kind[s.para] ?? KIND.body : KIND.body;
  }

  private leftOut(kind: number): boolean {
    const r = this.rules;
    return ((kind === KIND.footnote || kind === KIND.reference) && r.footnotes)
      || ((kind === KIND.table || kind === KIND.caption) && r.tables)
      || (kind === KIND.contents && r.contents)
      || (kind === KIND.running && r.running);
  }

  /** Why sentence i is left out ("a footnote" …), or null if it is read. */
  reason(i: number): string | null {
    const s = this.model.sentences[i];
    if (!s || this.forced.has(s.para)) return null;
    const k = this.kindOf(i);
    return this.leftOut(k) ? REASON[k] : null;
  }

  /** The paragraphs that are left out right now (for showing them greyed). */
  quietParas(): Set<number> {
    const out = new Set<number>();
    this.layout.kind.forEach((k, p) => {
      if (k !== KIND.body && this.leftOut(k) && !this.forced.has(p)) out.add(p);
    });
    return out;
  }

  /** Page numbers and headings repeated on every page. */
  runningParas(): Set<number> {
    const out = new Set<number>();
    this.layout.kind.forEach((k, p) => { if (k === KIND.running) out.add(p); });
    return out;
  }

  /** Reads the paragraph of sentence i after all (until the document is closed). */
  force(i: number) {
    const s = this.model.sentences[i];
    if (!s || this.forced.has(s.para)) return;
    // The rest of the same block is read as well: the other footnotes on the
    // page, the rest of the table, the rest of the list.
    const group = (p: number) => (this.layout.kind[p] === KIND.caption ? KIND.table : this.layout.kind[p]);
    const g = group(s.para);
    for (let p = s.para; p < this.model.paras.length && group(p) === g; p++) {
      this.forced.add(p);
      const para = this.model.paras[p];
      for (let k = 0; k < para.sentenceCount; k++) this.cache.delete(para.firstSentence + k);
      if (g === KIND.body) break;
    }
    this.sums = null;
    this.version++;
  }

  private entry(i: number): Entry {
    let en = this.cache.get(i);
    if (en) return en;
    en = this.build(i);
    this.cache.set(i, en);
    return en;
  }

  private build(i: number): Entry {
    const s = this.model.sentences[i];
    if (!s || this.reason(i)) return EMPTY;
    let t = Mapped.of(s.text);
    if (this.rules.footnotes) {
      const marks = this.layout.marks.get(s.para);
      if (marks) {
        const mine: number[] = [];
        for (let k = 0; k + 1 < marks.length; k += 2) {
          if (marks[k] >= s.start && marks[k + 1] <= s.end) mine.push(marks[k] - s.start, marks[k + 1] - s.start);
        }
        t = t.cut(mine);
      }
    }
    if (this.rules.citations) t = withoutCitations(t);
    const fix = this.fix;
    if (fix) t = t.replace(fix.re, (m) => fix.to.get(m[0].replace(/\s+/g, ' ').toLowerCase()) ?? null);
    // The same tidying as speakable(): dot leaders, rows of symbols, extra spaces.
    t = t.replace(/\s*\.{3,}\s*\d*$/g, '').replace(/[_=*~#]{3,}/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t.text || !HAS_SPEECH.test(t.text)) return EMPTY;
    return { text: t.text, s: t.s, e: t.e, key: t.text === speakable(s.text) ? '' : hash(t.text) };
  }

  /** What the voice says for sentence i ('' = nothing). */
  text(i: number): string {
    return this.entry(i).text;
  }

  /** True when sentence i is passed over when reading aloud. */
  silent(i: number): boolean {
    return this.entry(i).text === '';
  }

  /**
   * Tells stored audio apart: '' when the sentence is spoken as written,
   * '-' when nothing is said, otherwise a fingerprint of what is said instead.
   */
  key(i: number): string {
    return this.entry(i).key;
  }

  /** Where the spoken letters [a, b) of sentence i are in the sentence as written. */
  range(i: number, a: number, b: number): [number, number] {
    const en = this.entry(i);
    const n = en.text.length;
    if (n === 0) return [0, 0];
    a = Math.max(0, Math.min(n - 1, a));
    b = Math.max(a + 1, Math.min(n, b));
    let start = en.s[a];
    let end = en.e[a];
    for (let k = a + 1; k < b; k++) {
      if (en.s[k] < start) start = en.s[k];
      if (en.e[k] > end) end = en.e[k];
    }
    return [start, end];
  }

  /** The first sentence at or after i that is spoken (-1: none). */
  from(i: number): number {
    const n = this.model.sentences.length;
    for (let k = Math.max(0, i); k < n; k++) if (!this.silent(k)) return k;
    return -1;
  }

  /** The next spoken sentence after i (-1: none). */
  next(i: number): number {
    return this.from(i + 1);
  }

  /** The spoken sentence before i (-1: none). */
  prev(i: number): number {
    for (let k = Math.min(i, this.model.sentences.length) - 1; k >= 0; k--) if (!this.silent(k)) return k;
    return -1;
  }

  private prefix(): Float64Array {
    if (!this.sums) {
      const n = this.model.sentences.length;
      const sums = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + this.entry(i).text.length;
      this.sums = sums;
    }
    return this.sums;
  }

  /** Letters spoken before sentence i (for estimating listening time). */
  before(i: number): number {
    const p = this.prefix();
    return p[Math.max(0, Math.min(p.length - 1, i))];
  }

  get total(): number {
    const p = this.prefix();
    return p[p.length - 1];
  }

  /** The sentence that is being spoken `letters` further on (or back, if negative) from the start of sentence i. */
  ahead(i: number, letters: number): number {
    const p = this.prefix();
    const n = this.model.sentences.length;
    if (n === 0) return 0;
    const target = Math.max(0, Math.min(p[n], p[Math.max(0, Math.min(n, i))] + letters));
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (p[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Sentences that need no audio at all. */
  silentIndices(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.model.sentences.length; i++) if (this.silent(i)) out.push(i);
    return out;
  }

  /** The sentences that are not spoken as written, with their fingerprints. */
  keys(): { i: number; k: string }[] {
    const out: { i: number; k: string }[] = [];
    for (let i = 0; i < this.model.sentences.length; i++) {
      const k = this.key(i);
      if (k) out.push({ i, k });
    }
    return out;
  }
}

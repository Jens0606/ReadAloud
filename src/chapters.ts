// The chapters of a document: from the PDF's own outline (its "bookmarks")
// when it has one, otherwise from headings found in the text (larger type,
// "Chapter 3", "Appendix B", "Introduction" …).
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextModel } from './textmodel';
import { RUN_FIELDS, type DocText } from './types';

export interface Chapter {
  title: string;
  /** 0 = top level, 1 = a section inside it, 2 = a sub-section */
  level: number;
  page: number;
  /** the first sentence of the chapter */
  sentence: number;
}

const MAX_CHAPTERS = 600;

/** Letters and digits only, lower case: for comparing titles. */
function key(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Tidies a heading for showing in the list. */
export function cleanTitle(text: string): string {
  const t = text
    .replace(/\s+/g, ' ')
    .replace(/\s*[.·•_]{3,}\s*\d*\s*$/, '') // dot leaders and a page number
    .trim();
  return t.length > 110 ? t.slice(0, 107).trimEnd() + '…' : t;
}

/** The first sentence on a page (or on the next page that has any text). */
export function firstSentenceOfPage(model: TextModel, page: number): number {
  const { paras, sentences } = model;
  let lo = 0;
  let hi = paras.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (paras[mid].page < page) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < paras.length; i++) if (paras[i].sentenceCount > 0) return paras[i].firstSentence;
  return Math.max(0, sentences.length - 1);
}

/** The page a sentence is on. */
export function pageOfSentence(model: TextModel, i: number): number {
  const s = model.sentences[i];
  return s ? model.paras[s.para].page : 1;
}

/** Where on its page a heading with this title starts (the top of the page if it is not found). */
function sentenceForTitle(model: TextModel, page: number, title: string): number {
  const want = key(title);
  const fallback = firstSentenceOfPage(model, page);
  if (want.length < 2) return fallback;
  let loose = -1;
  for (const p of model.paras) {
    if (p.page < page) continue;
    // Some outlines point at the end of the page before the heading: look one page on as well.
    if (p.page > page + 1) break;
    if (p.sentenceCount === 0) continue;
    const have = key(p.text.slice(0, 300));
    if (!have) continue;
    if (have.startsWith(want) || (have.length >= 4 && want.startsWith(have))) return p.firstSentence;
    if (p.page === page && loose < 0 && have.length <= want.length * 3 && have.includes(want)) loose = p.firstSentence;
  }
  return loose >= 0 ? loose : fallback;
}

type OutlineNode = { title: string; dest: string | unknown[] | null; items?: OutlineNode[] };

async function destPage(pdf: PDFDocumentProxy, dest: OutlineNode['dest']): Promise<number | null> {
  try {
    const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(d) || d.length === 0) return null;
    const ref = d[0];
    if (typeof ref === 'number') return Number.isInteger(ref) ? ref + 1 : null;
    if (ref && typeof ref === 'object') return (await pdf.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])) + 1;
  } catch {
    /* a broken link in the outline: skip it */
  }
  return null;
}

/** The chapter list stored in the PDF itself (empty when it has none). */
export async function outlineChapters(pdf: PDFDocumentProxy, model: TextModel): Promise<Chapter[]> {
  let outline: OutlineNode[] | null = null;
  try {
    outline = (await pdf.getOutline()) as OutlineNode[] | null;
  } catch {
    return [];
  }
  if (!outline?.length) return [];
  const out: Chapter[] = [];
  const walk = async (items: OutlineNode[], level: number) => {
    for (const it of items) {
      if (out.length >= MAX_CHAPTERS) return;
      const title = cleanTitle(it.title ?? '');
      const page = it.dest ? await destPage(pdf, it.dest) : null;
      if (title && page && page >= 1 && page <= pdf.numPages) {
        out.push({ title, level, page, sentence: sentenceForTitle(model, page, title) });
      }
      if (it.items?.length && level < 2) await walk(it.items, level + 1);
    }
  };
  await walk(outline, 0);
  return out;
}

const NAMED = /^(chapter|part|section|appendix|book|lecture|module|unit|lesson|annex(?:ure)?|schedule)\s+(\d{1,3}|[ivxlc]{1,7}|[a-h]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const NAMED_ONLY = /^(chapter|part|section|appendix|book|lecture|module|unit|lesson|annex(?:ure)?|schedule)\s+\S{1,7}[.:]?$/i;
const FRONT_BACK = /^(table of contents|contents|introduction|preface|foreword|prologue|epilogue|conclusions?|summary|executive summary|abstract|acknowledge?ments|references|bibliography|glossary|index|appendix|appendices|about the authors?|overview|background|notes)$/i;

interface Candidate {
  para: number;
  /** every paragraph the heading fills ("Chapter 3" and its name on the next line are two) */
  paras: number[];
  page: number;
  title: string;
  /** type size compared with the body text (1 = same) */
  ratio: number;
  named: boolean;
}

interface Found { title: string; level: number; page: number; sentence: number; paras: number[] }

/** Finds headings in the text itself, from type size and wording. */
function findHeadings(doc: DocText, model: TextModel): Found[] {
  // The size most of the text is set in, and the size of each paragraph.
  const sizeChars = new Map<number, number>();
  const paraSize = new Map<number, number>();
  let base = 0;
  for (const pg of doc.pages) {
    const r = pg.runs;
    if (r && !pg.ocr) {
      const sum = new Map<number, [number, number]>();
      for (let i = 0; i + RUN_FIELDS - 1 < r.length; i += RUN_FIELDS) {
        const n = Math.max(1, r[i + 2] - r[i + 1]);
        const hgt = r[i + 6];
        if (!(hgt > 0)) continue;
        const k = Math.round(hgt * 2);
        sizeChars.set(k, (sizeChars.get(k) ?? 0) + n);
        const cur = sum.get(r[i]) ?? [0, 0];
        cur[0] += hgt * n;
        cur[1] += n;
        sum.set(r[i], cur);
      }
      for (const [local, [total, n]] of sum) paraSize.set(base + local, total / n);
    }
    base += pg.paragraphs.length;
  }
  let body = 0;
  let most = 0;
  for (const [k, n] of sizeChars) if (n > most) { most = n; body = k / 2; }

  const found: Candidate[] = [];
  for (const p of model.paras) {
    if (p.sentenceCount === 0) continue;
    const text = p.text.trim();
    if (text.length < 2 || text.length > 140 || !/\p{L}/u.test(text)) continue;
    const size = paraSize.get(p.index);
    const ratio = body > 0 && size ? size / body : 1;
    const named = (NAMED.test(text) && text.length <= 100) || (FRONT_BACK.test(text.replace(/[.:]$/, '')) && ratio >= 0.98);
    const big = ratio >= 1.15 && !/[.,;]$/.test(text) && text.split(' ').length <= 18;
    if (named || big) found.push({ para: p.index, paras: [p.index], page: p.page, title: text, ratio, named });
  }

  // "Chapter 3" on one line and its name on the next are one heading.
  const joined: Candidate[] = [];
  for (let i = 0; i < found.length; i++) {
    const c = { ...found[i] };
    const next = found[i + 1];
    if (next && next.para === c.para + 1 && next.page === c.page && NAMED_ONLY.test(c.title) && !NAMED.test(next.title)) {
      c.title = `${c.title.replace(/[.:]$/, '')}: ${next.title}`;
      c.ratio = Math.max(c.ratio, next.ratio);
      c.paras = [...c.paras, ...next.paras];
      i++;
    }
    joined.push(c);
  }

  // Lines that keep coming back are page headers, not chapters.
  const times = new Map<string, number>();
  for (const c of joined) times.set(key(c.title), (times.get(key(c.title)) ?? 0) + 1);
  // A page full of "headings" is a contents page or a list: keep its first one only.
  const perPage = new Map<number, number>();
  for (const c of joined) perPage.set(c.page, (perPage.get(c.page) ?? 0) + 1);
  const seenPage = new Set<number>();
  const kept = joined.filter((c) => {
    if ((times.get(key(c.title)) ?? 0) >= 4) return false;
    if ((perPage.get(c.page) ?? 0) > 6) {
      if (seenPage.has(c.page)) return false;
      seenPage.add(c.page);
    }
    return true;
  });
  if (kept.length === 0) return [];

  // Levels from the type sizes: the largest size used more than once is the top level.
  const classes: { ratio: number; n: number }[] = [];
  for (const c of [...kept].sort((a, b) => b.ratio - a.ratio)) {
    const last = classes[classes.length - 1];
    if (last && last.ratio / c.ratio <= 1.07) last.n++;
    else classes.push({ ratio: c.ratio, n: 1 });
  }
  let main = classes.findIndex((c) => c.n >= 2);
  if (main < 0) main = 0;
  const levelOf = (c: Candidate): number => {
    if (c.named && /^(chapter|part|book)\b/i.test(c.title)) return 0;
    const idx = classes.findIndex((k) => k.ratio / c.ratio <= 1.07);
    return Math.max(0, Math.min(2, idx - main));
  };

  return kept.map((c) => ({
    title: cleanTitle(c.title),
    level: levelOf(c),
    page: c.page,
    sentence: model.paras[c.para].firstSentence,
    paras: c.paras,
  }));
}

/** Finds headings in the text itself, for documents without an outline. */
export function detectChapters(doc: DocText, model: TextModel): Chapter[] {
  let out: Chapter[] = findHeadings(doc, model).map(({ title, level, page, sentence }) => ({ title, level, page, sentence }));
  // A very long list is easier to use without its smallest headings.
  for (let max = 1; out.length > 300 && max >= 0; max--) out = out.filter((c) => c.level <= max);
  return out.slice(0, MAX_CHAPTERS);
}

/** The paragraphs of a PDF that are headings, with their level (0–2), so the text view can show them larger. */
export function detectHeadings(doc: DocText, model: TextModel): [number, number][] {
  return findHeadings(doc, model).flatMap((f) => f.paras.map((p): [number, number] => [p, f.level]));
}

/** Documents that are not PDFs keep a list of their headings: these are the chapters. */
export function headingChapters(doc: DocText, model: TextModel): Chapter[] {
  let out: Chapter[] = [];
  for (const [para, level] of doc.headings ?? []) {
    const p = model.paras[para];
    if (!p || p.sentenceCount === 0) continue;
    const title = cleanTitle(p.text);
    if (title) out.push({ title, level: Math.max(0, Math.min(2, level)), page: p.page, sentence: p.firstSentence });
  }
  for (let max = 1; out.length > 300 && max >= 0; max--) out = out.filter((c) => c.level <= max);
  return out.slice(0, MAX_CHAPTERS);
}

/**
 * The chapters to step through with "next chapter": the top level, or one
 * level further down when the top level is a single title for the whole document.
 */
export function mainChapters(chapters: Chapter[]): Chapter[] {
  for (let level = 0; level <= 2; level++) {
    const list = chapters.filter((c) => c.level <= level);
    if (list.length >= 2) return list;
  }
  return chapters;
}

/** The chapter a sentence belongs to (index into `chapters`, -1 before the first). */
export function chapterAt(chapters: Chapter[], sentence: number): number {
  let best = -1;
  for (let i = 0; i < chapters.length; i++) if (chapters[i].sentence <= sentence) best = i;
  return best;
}

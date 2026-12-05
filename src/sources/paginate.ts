// Documents that are not PDFs have no pages of their own. Their paragraphs
// are dealt onto pages of a comfortable length, so that "page 12 of 80", the
// page slider, bookmarks and "go to page" work the same for every document.
import type { PageText } from '../types';
import type { Block } from './blocks';

/** About one printed page of text. */
export const PAGE_CHARS = 1900;
/** A paragraph longer than this is cut into pieces at sentence ends. */
const PARA_MAX = 1400;

export interface Paginated {
  pages: PageText[];
  /** [paragraph index counted through the whole document, level 0–2] for each heading */
  headings: [number, number][];
  charCount: number;
}

/** Cuts a very long paragraph into pieces of a readable size, at the ends of sentences. */
export function splitLong(text: string, max = PARA_MAX): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    // The last sentence end in the window, or failing that the last space.
    let cut = -1;
    const ends = /[.!?…]["'”’)\]]*\s+/g;
    for (let m = ends.exec(window); m; m = ends.exec(window)) if (m.index > max * 0.35) cut = m.index + m[0].length;
    if (cut < 0) cut = window.lastIndexOf(' ') + 1;
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

export interface PaginateOptions {
  pageChars?: number;
  /** The blocks' own breaks are the document's real pages (Word): no other page breaks are made. */
  fixed?: boolean;
}

export function paginate(blocks: Block[], options: PaginateOptions = {}): Paginated {
  const pageChars = options.pageChars ?? PAGE_CHARS;
  const fixed = options.fixed === true;
  const pages: PageText[] = [];
  const headings: [number, number][] = [];
  let current: string[] = [];
  let size = 0;
  let count = 0;
  let charCount = 0;
  const close = () => {
    if (current.length === 0) return;
    pages.push({ page: pages.length + 1, paragraphs: current });
    current = [];
    size = 0;
  };

  // Heading levels as used in the document: its biggest heading is level 0.
  const used = [...new Set(blocks.filter((b) => b.heading).map((b) => b.heading!))].sort((a, b) => a - b);
  const levelOf = (h: number) => Math.min(2, used.indexOf(h));
  // The headings that divide the document into its chapters: the biggest kind,
  // or the next kind down when the biggest is only the title of the whole document.
  let main = 0;
  for (; main < 2; main++) if (blocks.filter((b) => b.heading && levelOf(b.heading) <= main).length >= 2) break;

  for (const b of blocks) {
    const pieces = b.heading ? [b.text] : splitLong(b.text);
    for (const [i, text] of pieces.entries()) {
      if (!text) continue;
      // A new part starts a new page; so does a main heading once the page is well filled,
      // and a heading never sits alone at the foot of a page.
      const startsPart = i === 0 && b.breakBefore;
      const mainHeading = !fixed && i === 0 && b.heading !== undefined && levelOf(b.heading) <= main && size > pageChars * 0.25;
      const lateHeading = !fixed && i === 0 && b.heading !== undefined && size > pageChars * 0.8;
      // (a "real" page that runs to many times the usual length is cut all the same)
      const full = size > 0 && size + text.length > pageChars * (fixed ? 6 : 1.15);
      if (startsPart || mainHeading || lateHeading || full) close();
      if (b.heading && i === 0) headings.push([count, levelOf(b.heading)]);
      current.push(text);
      size += text.length;
      charCount += text.length;
      count++;
      if (!fixed && size >= pageChars && !b.heading) close();
    }
  }
  close();
  return { pages, headings, charCount };
}

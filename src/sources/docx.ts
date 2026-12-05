// Reads the text of a Word document (.docx): paragraphs, headings, lists and
// tables, and where Word itself put the page breaks.
import { readZip } from '../zip';
import { tidy, type Block } from './blocks';

export class SourceError extends Error {}

export interface DocxResult {
  title: string | null;
  blocks: Block[];
  /** Word noted where its pages begin: the blocks' breakBefore are the document's real pages. */
  realPages: boolean;
}

export type XmlParser = (text: string) => Document;

const domXml: XmlParser = (text) => new DOMParser().parseFromString(text, 'application/xml');

const local = (n: Node) => ((n as Element).localName || n.nodeName.replace(/^.*:/, '')).toLowerCase();
const kids = (el: Element, name?: string) => Array.from(el.childNodes).filter((n) => n.nodeType === 1 && (!name || local(n) === name)) as Element[];
const kid = (el: Element | undefined | null, name: string) => (el ? kids(el, name)[0] : undefined);
/** The value of w:val (or another w: attribute) whatever prefix the file uses. */
function attr(el: Element | undefined | null, name: string): string | null {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if ((a.localName || a.name.replace(/^.*:/, '')) === name) return a.value;
  return null;
}

const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function roman(n: number): string {
  let out = '';
  for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
  return out;
}
function letters(n: number): string {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(97 + ((n - 1) % 26)) + out;
  return out;
}

/** How a numbered or bulleted paragraph begins ("3. ", "b. ", "• "). */
class Lists {
  /** numId → abstract list id */
  private abstractOf = new Map<string, string>();
  /** abstract id → level → [format, first number] */
  private levels = new Map<string, Map<number, [string, number]>>();
  private counters = new Map<string, number[]>();

  constructor(doc: Document | null) {
    if (!doc) return;
    const root = doc.documentElement;
    for (const a of kids(root, 'abstractnum')) {
      const byLevel = new Map<number, [string, number]>();
      for (const l of kids(a, 'lvl')) {
        byLevel.set(Number(attr(l, 'ilvl')) || 0, [attr(kid(l, 'numfmt'), 'val') ?? 'decimal', Number(attr(kid(l, 'start'), 'val') ?? '1') || 1]);
      }
      this.levels.set(attr(a, 'abstractNumId') ?? '', byLevel);
    }
    for (const n of kids(root, 'num')) this.abstractOf.set(attr(n, 'numId') ?? '', attr(kid(n, 'abstractnumid'), 'val') ?? '');
  }

  mark(numId: string, level: number): string {
    if (numId === '0') return ''; // "no list"
    const abstract = this.abstractOf.get(numId);
    const [format, start] = this.levels.get(abstract ?? '')?.get(level) ?? ['bullet', 1];
    if (format === 'bullet' || format === 'none') return format === 'none' ? '' : '• ';
    const key = abstract ?? numId;
    const c = this.counters.get(key) ?? [];
    c[level] = c[level] === undefined ? start : c[level] + 1;
    c.length = level + 1; // deeper levels start again
    this.counters.set(key, c);
    const n = c[level];
    if (format === 'lowerLetter' || format === 'upperLetter') return (format === 'upperLetter' ? letters(n).toUpperCase() : letters(n)) + '. ';
    if (format === 'lowerRoman' || format === 'upperRoman') return (format === 'upperRoman' ? roman(n).toUpperCase() : roman(n)) + '. ';
    return `${n}. `;
  }
}

/** Style id → heading level (1–6), from the styles' built-in names ("heading 2" in every language). */
function headingStyles(doc: Document | null): { level: Map<string, number>; title: Set<string>; lists: Map<string, [string, number]> } {
  const level = new Map<string, number>();
  const title = new Set<string>();
  const lists = new Map<string, [string, number]>();
  if (!doc) return { level, title, lists };
  for (const s of kids(doc.documentElement, 'style')) {
    const id = attr(s, 'styleId') ?? '';
    const name = (attr(kid(s, 'name'), 'val') ?? '').toLowerCase();
    const m = /^heading (\d)$/.exec(name);
    const outline = attr(kid(kid(s, 'ppr'), 'outlinelvl'), 'val');
    if (m) level.set(id, Number(m[1]));
    else if (outline !== null && Number(outline) < 6) level.set(id, Number(outline) + 1);
    if (name === 'title') title.add(id);
    const numPr = kid(kid(s, 'ppr'), 'numpr');
    const numId = attr(kid(numPr, 'numid'), 'val');
    if (numId) lists.set(id, [numId, Number(attr(kid(numPr, 'ilvl'), 'val') ?? '0') || 0]);
  }
  return { level, title, lists };
}

/** Parts of a paragraph that hold no text of the document itself. */
const NOT_TEXT = new Set([
  'ppr', 'rpr', 'drawing', 'pict', 'object', 'alternatecontent', 'instrtext', 'deltext', 'del', 'movefrom',
  'footnotereference', 'endnotereference', 'commentreference', 'annotationref', 'footnoteref', 'endnoteref',
  'bookmarkstart', 'bookmarkend', 'prooferr', 'sectpr', 'tblpr', 'tblgrid', 'trpr', 'tcpr',
]);

export async function readDocx(file: Blob, parse: XmlParser = domXml): Promise<DocxResult> {
  let entries: Awaited<ReturnType<typeof readZip>>;
  try {
    entries = await readZip(file);
  } catch {
    throw new SourceError('This file is not a Word document that can be read. Old Word files (.doc) need to be saved as .docx or PDF first.');
  }
  const part = async (name: string): Promise<Document | null> => {
    const e = entries.find((x) => x.name === name);
    if (!e) return null;
    const doc = parse(await e.text());
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  };
  const main = await part('word/document.xml');
  if (!main) throw new SourceError('This file is not a Word document that can be read. Old Word files (.doc) need to be saved as .docx or PDF first.');
  const styles = headingStyles(await part('word/styles.xml'));
  const lists = new Lists(await part('word/numbering.xml'));

  const blocks: Block[] = [];
  let pendingBreak = false;
  let rendered = 0;
  let titleStyled: string | null = null;

  /** The text of one paragraph; notes where a page begins inside or before it. */
  const paragraphText = (p: Element): { text: string; breakBefore: boolean } => {
    let text = '';
    let breakBefore = false;
    const walk = (el: Element) => {
      for (const c of kids(el)) {
        const name = local(c);
        if (NOT_TEXT.has(name)) continue;
        if (name === 't') text += c.textContent ?? '';
        else if (name === 'tab') text += ' ';
        else if (name === 'cr') text += ' ';
        else if (name === 'nobreakhyphen') text += '-';
        else if (name === 'sym') text += '';
        else if (name === 'br') {
          if (attr(c, 'type') === 'page') {
            if (text.trim() === '') breakBefore = true;
            else pendingBreak = true;
          } else text += ' ';
        } else if (name === 'lastrenderedpagebreak') {
          rendered++;
          if (text.trim() === '') breakBefore = true;
          else pendingBreak = true;
        } else walk(c);
      }
    };
    walk(p);
    return { text: tidy(text), breakBefore };
  };

  /** One paragraph as a block, or null when it holds no text. */
  const paragraph = (p: Element): Block | null => {
    const pPr = kid(p, 'ppr');
    const style = attr(kid(pPr, 'pstyle'), 'val') ?? '';
    const before = pendingBreak || kid(pPr, 'pagebreakbefore') !== undefined;
    pendingBreak = false;
    const { text, breakBefore } = paragraphText(p);
    // The last paragraph of a section: the next section may start on a new page.
    const section = kid(pPr, 'sectpr');
    if (section && attr(kid(section, 'type'), 'val') !== 'continuous') pendingBreak = true;
    if (!text) {
      if (before || breakBefore) pendingBreak = true;
      return null;
    }
    const outline = attr(kid(pPr, 'outlinelvl'), 'val');
    const isTitle = styles.title.has(style);
    const heading = styles.level.get(style) ?? (outline !== null && Number(outline) < 6 ? Number(outline) + 1 : isTitle ? 1 : undefined);
    const numPr = kid(pPr, 'numpr');
    const own = attr(kid(numPr, 'numid'), 'val');
    const list: [string, number] | undefined = own !== null ? [own, Number(attr(kid(numPr, 'ilvl'), 'val') ?? '0') || 0] : styles.lists.get(style);
    if (isTitle && titleStyled === null) titleStyled = text;
    const b: Block = { text: (list && !heading ? lists.mark(list[0], list[1]) : '') + text };
    if (heading) b.heading = heading;
    if (before || breakBefore) b.breakBefore = true;
    return b;
  };

  /** Every paragraph inside a table cell (tables inside it too), as one piece of text. */
  const cellText = (cell: Element): { text: string; breakBefore: boolean } => {
    const parts: string[] = [];
    let breakBefore = false;
    const walk = (x: Element) => {
      for (const k of kids(x)) {
        const name = local(k);
        if (name === 'p') {
          const b = paragraph(k);
          if (b) {
            parts.push(b.text);
            breakBefore ||= !!b.breakBefore;
          }
        } else if (name === 'tbl' || name === 'tr' || name === 'tc' || name === 'sdt' || name === 'sdtcontent') walk(k);
      }
    };
    walk(cell);
    return { text: tidy(parts.join(' ')), breakBefore };
  };

  const body = (el: Element) => {
    for (const c of kids(el)) {
      const name = local(c);
      if (name === 'p') {
        const b = paragraph(c);
        if (b) blocks.push(b);
      } else if (name === 'tbl') {
        for (const row of kids(c, 'tr')) {
          const cells: string[] = [];
          let breakBefore = false;
          for (const cell of kids(row, 'tc')) {
            const got = cellText(cell);
            if (got.text) cells.push(got.text);
            breakBefore ||= got.breakBefore;
          }
          if (cells.length) blocks.push(breakBefore ? { text: cells.join(' | '), breakBefore } : { text: cells.join(' | ') });
        }
      } else if (name === 'sdt' || name === 'sdtcontent' || name === 'body' || name === 'customxml' || name === 'smarttag' || name === 'ins') body(c);
    }
  };
  body(main.documentElement);
  if (blocks.length) delete blocks[0].breakBefore;

  // The title the author filled in, unless it is a left-over of a template.
  let title: string | null = null;
  const core = await part('docProps/core.xml');
  if (core) {
    const t = tidy(Array.from(core.documentElement.childNodes).find((n) => n.nodeType === 1 && local(n) === 'title')?.textContent ?? '');
    if (t && t.length <= 200 && !/^(untitled|document\d*|microsoft word|title)$/i.test(t)) title = t;
  }
  title ??= titleStyled;

  // Word's own page breaks are used when they give believable pages.
  const breaks = blocks.filter((b) => b.breakBefore).length;
  const chars = blocks.reduce((n, b) => n + b.text.length, 0);
  const perPage = chars / (breaks + 1);
  const realPages = rendered > 0 && perPage >= 250 && perPage <= 6500;
  return { title, blocks, realPages };
}

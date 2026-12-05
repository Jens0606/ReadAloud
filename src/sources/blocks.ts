// The common shape every source (Word, EPUB, web page, plain text) is turned
// into before it becomes a document: a list of paragraphs, some of which are
// headings. This file also reads that shape out of an HTML or XHTML tree.

export interface Block {
  text: string;
  /** 1 = the biggest kind of heading … 6 = the smallest; absent for ordinary text */
  heading?: number;
  /** a new part begins here (a new chapter file of a book): start a new page */
  breakBefore?: boolean;
}

/** Spaces of every kind become one plain space. */
export function tidy(text: string): string {
  return text.replace(/[\s\u00a0\u2000-\u200b\u202f\u3000\ufeff]+/g, ' ').trim();
}

const SKIP = new Set([
  'script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'svg', 'math', 'canvas', 'video', 'audio',
  'iframe', 'object', 'embed', 'nav', 'form', 'button', 'select', 'input', 'textarea', 'dialog', 'menu',
]);
const BLOCKS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'blockquote', 'figure', 'figcaption', 'pre', 'address',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'caption', 'details', 'summary', 'hr', 'body', 'html',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'center', 'fieldset',
]);

const nameOf = (el: Element) => (el.localName || el.tagName || '').toLowerCase();

function hidden(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  const style = el.getAttribute('style');
  return !!style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style);
}

/** A footnote number in the text ("¹", "[3]") adds nothing when read and glues itself to the word before it. */
function noteMark(el: Element): boolean {
  const name = nameOf(el);
  if (name !== 'sup' && name !== 'a') return false;
  const t = tidy(el.textContent ?? '');
  if (t.length > 5 || !/^[[(]?(\d{1,3}|[*†‡§])[\])]?$/.test(t)) return false;
  if (name === 'sup') return true;
  const marks = `${el.getAttribute('epub:type') ?? ''} ${el.getAttribute('role') ?? ''} ${el.getAttribute('class') ?? ''}`;
  return /noteref|footnote|fnref/i.test(marks) || /#(fn|footnote|note|cite_note|endnote)/i.test(el.getAttribute('href') ?? '');
}

/**
 * The readable text under `root`, paragraph by paragraph, in reading order.
 * Menus, scripts, forms and hidden parts are left out.
 */
export function htmlBlocks(root: Element): Block[] {
  const out: Block[] = [];
  let buf = '';
  let heading: number | undefined;
  const flush = () => {
    const text = tidy(buf);
    buf = '';
    if (text) out.push(heading ? { text, heading } : { text });
  };

  const walk = (node: Node, list: { ordered: boolean; n: number } | null) => {
    if (node.nodeType === 3) {
      buf += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const name = nameOf(el);
    if (SKIP.has(name) || hidden(el) || noteMark(el)) return;
    if (name === 'br') {
      buf += '\n';
      return;
    }
    if (name === 'img') {
      return;
    }
    if (name === 'hr') {
      flush();
      return;
    }
    if (name === 'tr') {
      // A row of a table is one line, its cells set apart.
      flush();
      const cells: string[] = [];
      for (const c of Array.from(el.children)) {
        const t = tidy(c.textContent ?? '');
        if (t) cells.push(t);
      }
      if (cells.length) out.push({ text: cells.join(' | ') });
      return;
    }
    if (name === 'pre') {
      flush();
      for (const line of (el.textContent ?? '').split(/\n\s*\n/)) {
        const t = tidy(line);
        if (t) out.push({ text: t });
      }
      return;
    }
    const block = BLOCKS.has(name);
    const level = /^h[1-6]$/.test(name) ? Number(name[1]) : 0;
    if (block) flush();
    const before = heading;
    if (level) heading = level;
    if (name === 'li' && list) {
      buf += list.ordered ? `${list.n++}. ` : '• ';
    }
    const inner = name === 'ul' ? { ordered: false, n: 1 } : name === 'ol' ? { ordered: true, n: Number(el.getAttribute('start')) || 1 } : list;
    for (const child of Array.from(el.childNodes)) walk(child, inner);
    if (block) flush();
    heading = before;
  };
  walk(root, null);

  // A line that is only a list bullet or number has no words: drop it.
  return out.filter((b) => !/^(•|\d+\.)$/.test(b.text));
}

/** The signs Markdown uses for bold, links and the like are taken out; the words stay. */
function plainMarkdown(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // pictures
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links: the words of the link
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2') // bold
    .replace(/(?<![\w*])([*_])(?=\S)(.+?)(?<=\S)\1(?![\w*])/g, '$2') // italics
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

export interface TextOptions {
  /** the text is Markdown: its signs for bold, lists and quotes are not read out */
  markdown?: boolean;
}

/** Splits text at blank lines into paragraphs; lines that were only wrapped are joined again. */
export function textBlocks(text: string, options: TextOptions = {}): Block[] {
  const md = options.markdown === true;
  const out: Block[] = [];
  const clean = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  const lines = clean.split('\n');
  // Text with a line break after every paragraph and no blank lines at all:
  // each line is a paragraph. Text wrapped at a fixed width: blank lines separate paragraphs.
  const filled = lines.filter((l) => l.trim() !== '');
  const blank = lines.length - filled.length;
  const long = filled.filter((l) => l.length > 110).length;
  const wrapped = blank > 0 && long < filled.length * 0.2 && filled.length > 3;

  let para: string[] = [];
  const flush = () => {
    if (para.length === 0) return;
    // A word cut in two at the end of a wrapped line ("docu-" / "ment") is put together again.
    let text = para[0];
    for (const line of para.slice(1)) {
      if (wrapped && /\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(line)) text = text.slice(0, -1) + line;
      else text += ' ' + line;
    }
    const joined = tidy(text);
    para = [];
    if (joined) out.push({ text: joined });
  };
  let fenced = false;
  for (const raw of lines) {
    let line = raw.trim();
    if (line === '') {
      flush();
      continue;
    }
    if (md) {
      // ``` marks the start and the end of a piece of code; its lines stay as they are.
      if (/^(```|~~~)/.test(line)) {
        flush();
        fenced = !fenced;
        continue;
      }
      if (fenced) {
        flush();
        out.push({ text: tidy(line) });
        continue;
      }
      line = line.replace(/^(>\s?)+/, '');
      const item = /^([-*_]\s*){3,}$/.test(line) ? null : /^([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
      if (item) {
        // Each point of a list is a paragraph of its own.
        flush();
        line = `${/^\d/.test(item[1]) ? item[1].replace(')', '.') : '•'} ${item[2].replace(/^\[[ xX]\]\s+/, '')}`;
      }
      if (!/^#{1,6}\s/.test(line)) line = plainMarkdown(line);
      if (line === '') continue;
    }
    // Markdown-style headings ("# Title") and their underlined form.
    const hash = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (hash) {
      flush();
      out.push({ text: tidy(md ? plainMarkdown(hash[2]) : hash[2]), heading: hash[1].length });
      continue;
    }
    if (/^(={3,}|-{3,})$/.test(line) && para.length === 1 && para[0].length <= 120) {
      const title = tidy(para[0]);
      para = [];
      out.push({ text: title, heading: line[0] === '=' ? 1 : 2 });
      continue;
    }
    if (/^([-*_]\s*){3,}$/.test(line)) {
      flush();
      continue;
    }
    if (wrapped) para.push(line);
    else {
      flush();
      para.push(line);
      flush();
    }
  }
  flush();
  return out;
}

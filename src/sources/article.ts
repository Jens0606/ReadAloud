// Takes the article out of a web page: the text someone came to read, without
// the menus, adverts, cookie notices and "related stories" around it.
import { Readability } from '@mozilla/readability';
import { htmlBlocks, tidy, type Block } from './blocks';
import { SourceError } from './docx';

export interface ArticleResult {
  title: string | null;
  /** who wrote it, when the page says so */
  byline: string | null;
  /** the name of the site, when the page says so */
  site: string | null;
  blocks: Block[];
}

export type HtmlTextParser = (html: string) => Document;
const domHtml: HtmlTextParser = (html) => new DOMParser().parseFromString(html, 'text/html');

const chars = (blocks: Block[]) => blocks.reduce((n, b) => n + b.text.length, 0);
const same = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === b.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** "Budget passes | The Daily News" → "Budget passes" (when the site name is known or the tail is short). */
function withoutSite(title: string, site: string | null): string {
  const parts = title.split(/\s+[|–—·»-]\s+/);
  if (parts.length < 2) return title;
  const last = parts[parts.length - 1];
  if ((site && same(last, site)) || (last.length <= 28 && parts[0].length >= 12)) return parts.slice(0, -1).join(' – ');
  return title;
}

export function readArticle(page: Document, parse: HtmlTextParser = domHtml): ArticleResult {
  const meta = (names: string[]): string | null => {
    for (const m of Array.from(page.getElementsByTagName('meta'))) {
      const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').toLowerCase();
      const value = tidy(m.getAttribute('content') ?? '');
      if (value && names.includes(key)) return value;
    }
    return null;
  };
  const site = meta(['og:site_name', 'application-name']);
  const pageTitle = tidy(page.getElementsByTagName('title')[0]?.textContent ?? '');
  let title: string | null = meta(['og:title', 'twitter:title']) ?? (pageTitle ? withoutSite(pageTitle, site) : null);
  let byline: string | null = meta(['author', 'article:author_name', 'parsely-author']);

  // Everything readable on the page: used when no single article stands out
  // (a plain page of text, a forum thread, a page of documentation).
  const whole = page.body ? htmlBlocks(page.body) : [];

  let blocks: Block[] = [];
  try {
    // Readability changes the page it is given, so it works on a copy.
    const found = new Readability(page.cloneNode(true) as Document, { charThreshold: 300 }).parse();
    if (found?.content) {
      const body = parse(`<!doctype html><html><body>${found.content}</body></html>`).body;
      blocks = body ? htmlBlocks(body) : [];
      const t = tidy(found.title ?? '');
      if (t && !title) title = withoutSite(t, site);
      byline ??= tidy(found.byline ?? '') || null;
    }
  } catch (e) {
    console.warn('[article] the article could not be picked out; using the whole page', e);
  }
  // A page whose "article" is only a sliver of its text was probably misjudged.
  if (chars(blocks) < 250 || chars(blocks) < chars(whole) * 0.2) blocks = whole;
  if (chars(blocks) < 80) {
    throw new SourceError('No article text was found on this page. Some pages only show their text inside their own app or after signing in. You can copy the text there and use “Paste text” instead.');
  }

  // The title leads the document as its first heading.
  const first = blocks[0];
  if (title && !(first && same(first.text, title))) blocks.unshift({ text: title, heading: 1 });
  else if (first && title && !first.heading) blocks[0] = { text: first.text, heading: 1 };
  if (byline && byline.length > 80) byline = null;
  return { title: title ?? (first?.heading ? first.text : null), byline, site, blocks };
}

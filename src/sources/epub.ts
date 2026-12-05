// Reads an e-book (.epub): the chapters in reading order, the title and the
// cover picture. Copy-protected books cannot be read (their text is locked).
import { readZip } from '../zip';
import { htmlBlocks, tidy, type Block } from './blocks';
import { SourceError, type XmlParser } from './docx';

export interface EpubResult {
  title: string | null;
  author: string | null;
  blocks: Block[];
  /** the cover picture as it is in the book (any size), or null */
  cover: Blob | null;
}

export type HtmlParser = (text: string, type: 'application/xhtml+xml' | 'text/html') => Document;

const domXml: XmlParser = (text) => new DOMParser().parseFromString(text, 'application/xml');
const domHtml: HtmlParser = (text, type) => new DOMParser().parseFromString(text, type);

const local = (n: Node) => ((n as Element).localName || n.nodeName.replace(/^.*:/, '')).toLowerCase();
function all(root: Element | Document, name: string): Element[] {
  return (Array.from(root.getElementsByTagName('*')) as Element[]).filter((e) => local(e) === name);
}

/** "OEBPS/text/../images/a%20b.jpg" → "OEBPS/images/a b.jpg" */
export function resolvePath(base: string, href: string): string {
  let path = href.split('#')[0];
  try { path = decodeURIComponent(path); } catch { /* keep as written */ }
  if (path.startsWith('/')) return path.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const p of path.split('/')) {
    if (p === '..') parts.pop();
    else if (p !== '.' && p !== '') parts.push(p);
  }
  return parts.join('/');
}

const NOT_AN_EPUB = 'This file is not an e-book that can be read. ReadAloud reads EPUB books that are not copy-protected.';

export async function readEpub(file: Blob, parseXml: XmlParser = domXml, parseHtml: HtmlParser = domHtml): Promise<EpubResult> {
  let entries: Awaited<ReturnType<typeof readZip>>;
  try {
    entries = await readZip(file);
  } catch {
    throw new SourceError(NOT_AN_EPUB);
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  const find = (name: string) => byName.get(name) ?? entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
  const xml = async (name: string): Promise<Document | null> => {
    const e = find(name);
    if (!e) return null;
    const doc = parseXml((await e.text()).replace(/^\ufeff/, ''));
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  };

  // Books bought with copy protection have their chapters encrypted.
  const locks = await xml('META-INF/encryption.xml');
  if (locks) {
    const fontOnly = all(locks, 'encryptionmethod').every((m) => /embedding|pdf\/enc#RC/i.test(m.getAttribute('Algorithm') ?? ''));
    if (!fontOnly) throw new SourceError('This e-book is copy-protected, so its text cannot be read by other apps. Books without copy protection work.');
  }

  const container = await xml('META-INF/container.xml');
  const opfPath = container ? all(container, 'rootfile')[0]?.getAttribute('full-path') : entries.find((e) => /\.opf$/i.test(e.name))?.name;
  const opf = opfPath ? await xml(opfPath) : null;
  if (!opf || !opfPath) throw new SourceError(NOT_AN_EPUB);

  const meta = (name: string) => tidy(all(opf, name)[0]?.textContent ?? '') || null;
  const items = new Map<string, { href: string; type: string; props: string }>();
  for (const it of all(opf, 'item')) {
    items.set(it.getAttribute('id') ?? '', {
      href: resolvePath(opfPath, it.getAttribute('href') ?? ''),
      type: (it.getAttribute('media-type') ?? '').toLowerCase(),
      props: it.getAttribute('properties') ?? '',
    });
  }

  const blocks: Block[] = [];
  for (const ref of all(opf, 'itemref')) {
    const item = items.get(ref.getAttribute('idref') ?? '');
    if (!item || !/html|xml/.test(item.type || 'html')) continue;
    const entry = find(item.href);
    if (!entry) continue;
    const text = (await entry.text()).replace(/^\ufeff/, '');
    let doc = parseHtml(text, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length || !all(doc, 'body')[0]) doc = parseHtml(text, 'text/html');
    const body = all(doc, 'body')[0];
    if (!body) continue;
    const part = htmlBlocks(body);
    if (part.length === 0) continue;
    part[0] = { ...part[0], breakBefore: blocks.length > 0 };
    blocks.push(...part);
  }
  if (blocks.length === 0) throw new SourceError('No readable text was found in this e-book.');

  // The cover: marked as such in the list of files, or named by the older "cover" note.
  let cover: Blob | null = null;
  const named = all(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const coverItem = [...items.values()].find((i) => /\bcover-image\b/.test(i.props)) ?? (named ? items.get(named) : undefined);
  const coverEntry = coverItem && /^image\//.test(coverItem.type) ? find(coverItem.href) : undefined;
  if (coverEntry && coverEntry.size < 12_000_000) cover = new Blob([(await coverEntry.bytes()) as BlobPart], { type: coverItem!.type });

  return { title: meta('title'), author: meta('creator'), blocks, cover };
}

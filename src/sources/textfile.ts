// Plain text: reading a text file whatever way its letters were stored, and
// writing a document's paragraphs as a text file that reads back the same.
import { tidy, type Block } from './blocks';

function decodeWith(label: string, bytes: Uint8Array, fatal = false): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

/** The charset named in a "Content-Type: text/html; charset=…" line, or in the first part of an HTML file. */
export function charsetOf(contentType: string | null | undefined, head?: Uint8Array): string | null {
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? '')?.[1];
  if (fromHeader) return fromHeader.toLowerCase();
  if (head) {
    const start = decodeWith('windows-1252', head.subarray(0, 4096)) ?? '';
    const m = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(start) ?? /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(start);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/**
 * Bytes to text. A mark at the start of the file says how it was stored;
 * otherwise the named charset is used, then UTF-8, and for older files
 * (which are not valid UTF-8) the Western European Windows set.
 */
export function decodeText(bytes: Uint8Array, charset?: string | null): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decodeWith('utf-8', bytes.subarray(3)) ?? '';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return decodeWith('utf-16le', bytes.subarray(2)) ?? '';
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return decodeWith('utf-16be', bytes.subarray(2)) ?? '';
  if (charset && !/^utf-?8$/i.test(charset)) {
    const named = decodeWith(charset, bytes);
    if (named !== null) return named;
  }
  return decodeWith('utf-8', bytes, true) ?? decodeWith('windows-1252', bytes) ?? decodeWith('utf-8', bytes) ?? '';
}

/**
 * The paragraphs as a text file: a blank line between paragraphs and "# " before
 * headings, so the file opens anywhere and `textBlocks` reads it back the same.
 */
export function blocksToText(blocks: Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    let text = tidy(b.text);
    if (!text) continue;
    if (b.heading) text = `${'#'.repeat(Math.max(1, Math.min(6, b.heading)))} ${text.replace(/\s*#+$/, '')}`;
    out.push(text);
  }
  return out.join('\n\n') + '\n';
}

/** A title for text without one: its first line, cut at a sensible length. */
export function titleFromText(blocks: Block[]): string {
  const heading = blocks.find((b) => b.heading);
  const first = (heading && blocks.indexOf(heading) < 3 ? heading : blocks[0])?.text ?? '';
  const sentence = /^.{12,90}?[.!?:](?=\s|$)/.exec(first)?.[0] ?? first;
  let t = sentence.replace(/[.:]$/, '').trim();
  if (t.length > 80) t = t.slice(0, 80).replace(/\s+\S*$/, '') + '…';
  return t || 'Pasted text';
}

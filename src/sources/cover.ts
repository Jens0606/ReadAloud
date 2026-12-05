// The small picture a document has in the library. PDFs show their first page;
// an e-book shows its own cover; other documents get a plain cover with their
// title and what kind of document they are.
import type { SourceKind } from '../types';
import { KIND_LABEL } from './kinds';

const BAND: Record<SourceKind, string> = {
  pdf: '#b3261e',
  docx: '#2b579a',
  epub: '#6a4c93',
  text: '#3f6b4f',
  web: '#0f6e84',
};

const W = 360;
const H = 480;

function canvas(w: number, h: number): OffscreenCanvas | null {
  // (not there in the test environment, and in very old browsers: the library then shows the title's first letter)
  return typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(w, h);
}

function wrap(ctx: OffscreenCanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…';
  }
  // A single word wider than the cover is cut.
  return lines.map((l) => {
    while (l.length > 4 && ctx.measureText(l).width > width) l = l.slice(0, -2) + '…';
    return l;
  });
}

/** A plain cover: a coloured band saying what it is, and the title. */
export async function titleCover(title: string, kind: SourceKind, under?: string | null): Promise<Blob | undefined> {
  const c = canvas(W, H);
  const ctx = c?.getContext('2d');
  if (!c || !ctx) return undefined;
  try {
    // (drawn large: the library shows the cover at about a quarter of this size)
    ctx.fillStyle = '#fbf8f1';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = BAND[kind];
    ctx.fillRect(0, 0, W, 96);
    ctx.fillStyle = '#fff';
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(KIND_LABEL[kind], 24, 50);

    ctx.fillStyle = '#1f1d1a';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 50px Georgia, "Times New Roman", serif';
    let y = 176;
    for (const line of wrap(ctx, title, W - 48, under ? 4 : 5)) {
      ctx.fillText(line, 24, y);
      y += 60;
    }
    if (under) {
      ctx.fillStyle = '#6b665e';
      ctx.font = '32px system-ui, sans-serif';
      ctx.fillText(wrap(ctx, under, W - 48, 1)[0] ?? '', 24, H - 30);
    }
    return await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch (e) {
    console.warn('[cover] could not draw a cover', e);
    return undefined;
  }
}

/** A picture (an e-book's own cover, a scanned page) made small enough for the library. */
export async function pictureCover(picture: Blob): Promise<Blob | undefined> {
  if (typeof createImageBitmap === 'undefined') return undefined;
  try {
    const bmp = await createImageBitmap(picture);
    const scale = W / bmp.width;
    const w = W;
    const h = Math.max(1, Math.round(Math.min(bmp.height * scale, W * 1.6)));
    const c = canvas(w, h);
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return undefined;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, bmp.width, Math.min(bmp.height, h / scale), 0, 0, w, h);
    bmp.close();
    return await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  } catch {
    return undefined;
  }
}

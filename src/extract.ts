import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  itemsToLines,
  linesToParagraphs,
  ocrLinesToParagraphs,
  ocrTextToParagraphs,
  removeHeadersFooters,
  type Line,
  type TItem,
} from './textlayout';
import type { PageText } from './types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface ExtractProgress {
  phase: 'text' | 'ocr';
  page: number;
  total: number;
  /** 0..1 within the current OCR page */
  pageProgress?: number;
  message: string;
}

export interface ExtractResult {
  title: string | null;
  pageCount: number;
  pages: PageText[];
  ocrPages: number;
}

const IMAGE_OPS = new Set<number>([
  pdfjs.OPS.paintImageXObject,
  pdfjs.OPS.paintInlineImageXObject,
  pdfjs.OPS.paintImageMaskXObject,
  pdfjs.OPS.paintImageXObjectRepeat,
  pdfjs.OPS.paintInlineImageXObjectGroup,
]);

async function pageHasImages(page: PDFPageProxy): Promise<boolean> {
  const ops = await page.getOperatorList();
  return ops.fnArray.some((f) => IMAGE_OPS.has(f));
}

async function pageLines(page: PDFPageProxy): Promise<Line[]> {
  const content = await page.getTextContent();
  const items: TItem[] = [];
  for (const it of content.items) {
    if (!('str' in it)) continue;
    const [, , c, d, e, f] = it.transform as number[];
    items.push({
      str: it.str,
      x: e,
      y: f - page.view[1],
      w: it.width,
      size: Math.hypot(c, d) || it.height,
      eol: it.hasEOL,
    });
  }
  return itemsToLines(items);
}

async function renderForOcr(page: PDFPageProxy): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 });
  // Aim for ~2000px on the long side: good accuracy without running out of memory.
  const scale = Math.min(3, 2000 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

export async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  return pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
}

export async function extractPdf(
  data: ArrayBuffer,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded?: (pages: number) => void,
): Promise<ExtractResult> {
  const pdf = await openPdf(data);
  try {
    let title: string | null = null;
    try {
      const meta = await pdf.getMetadata();
      const t = (meta.info as { Title?: string } | undefined)?.Title;
      if (t && t.trim() && !/^untitled|^microsoft word/i.test(t.trim())) title = t.trim();
    } catch {
      /* no metadata */
    }

    const total = pdf.numPages;
    const allLines: Line[][] = [];
    const heights: number[] = [];
    for (let i = 1; i <= total; i++) {
      onProgress({ phase: 'text', page: i, total, message: `Reading text: page ${i} of ${total}` });
      const page = await pdf.getPage(i);
      allLines.push(await pageLines(page));
      // Baselines are measured from the bottom of the (possibly cropped) page.
      const [, y0, , y1] = page.view;
      heights.push(y1 - y0);
      page.cleanup();
    }

    const cleaned = removeHeadersFooters(allLines, heights);
    const pages: PageText[] = cleaned.map((lines, i) => ({
      page: i + 1,
      paragraphs: linesToParagraphs(lines),
    }));

    // Pages with (almost) no text but with pictures are probably scanned.
    const needOcr: number[] = [];
    for (const p of pages) {
      const chars = p.paragraphs.join('').length;
      if (chars < 20) {
        const page = await pdf.getPage(p.page);
        if (await pageHasImages(page)) needOcr.push(p.page);
        page.cleanup();
      }
    }

    if (needOcr.length > 0) {
      onOcrNeeded?.(needOcr.length);
      const { ocrCanvas } = await import('./ocr');
      for (let k = 0; k < needOcr.length; k++) {
        const n = needOcr[k];
        const label = `Recognising scanned page ${k + 1} of ${needOcr.length} (page ${n})`;
        onProgress({ phase: 'ocr', page: k + 1, total: needOcr.length, pageProgress: 0, message: label });
        const page = await pdf.getPage(n);
        const canvas = await renderForOcr(page);
        page.cleanup();
        const ocr = await ocrCanvas(canvas, (pp) =>
          onProgress({ phase: 'ocr', page: k + 1, total: needOcr.length, pageProgress: pp, message: label }),
        );
        canvas.width = canvas.height = 0;
        const paragraphs = ocr.lines.length ? ocrLinesToParagraphs(ocr.lines) : ocrTextToParagraphs(ocr.text);
        pages[n - 1] = { page: n, paragraphs, ocr: true };
      }
    }

    return { title, pageCount: total, pages, ocrPages: needOcr.length };
  } finally {
    await pdf.destroy();
  }
}

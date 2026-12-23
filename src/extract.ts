import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  itemsToLines,
  linesToParagraphsWithRuns,
  ocrLinesToParagraphsWithRuns,
  ocrTextToParagraphs,
  removeHeadersFooters,
  type Line,
  type ParaWithRuns,
  type TItem,
} from './textlayout';
import { RUN_FIELDS, type PageText } from './types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const assetBase = () => new URL(import.meta.env.BASE_URL + 'pdfjs/', location.href).href;

/** Text boxes: how far above/below the baseline a line of text reaches. */
const ASCENT = 0.86;
const BOX = 1.16;

function packRuns(paras: ParaWithRuns[], box: (r: ParaWithRuns['runs'][number]) => [number, number, number, number]): Float32Array {
  const n = paras.reduce((a, p) => a + p.runs.length, 0);
  const out = new Float32Array(n * RUN_FIELDS);
  let o = 0;
  paras.forEach((p, pi) => {
    for (const r of p.runs) {
      const [x, top, w, h] = box(r);
      out.set([pi, r.s, r.e, x, top, w, h, r.font ?? 0], o);
      o += RUN_FIELDS;
    }
  });
  return out;
}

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
  cover: Blob | null;
}

/** A small picture of the first page for the library. */
async function renderCover(pdf: PDFDocumentProxy): Promise<Blob | null> {
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 360 / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(Math.min(viewport.height, viewport.width * 1.6));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    canvas.width = canvas.height = 0;
    return blob;
  } catch {
    return null;
  }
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

async function pageLines(page: PDFPageProxy): Promise<{ lines: Line[]; w: number; h: number }> {
  const content = await page.getTextContent();
  // Positions are taken in "viewport" space (the page as displayed, after
  // rotation and cropping) so they match what is drawn on screen.
  const vp = page.getViewport({ scale: 1 });
  const items: TItem[] = [];
  const fontKind = (name: string): number => {
    const fam = (content.styles[name]?.fontFamily ?? '').toLowerCase();
    return fam.includes('mono') ? 2 : fam.includes('serif') && !fam.includes('sans') ? 1 : 0;
  };
  for (const it of content.items) {
    if (!('str' in it)) continue;
    const t = pdfjs.Util.transform(vp.transform, it.transform as number[]);
    items.push({
      font: fontKind(it.fontName),
      str: it.str,
      x: t[4],
      y: vp.height - t[5], // baseline, measured upwards from the bottom
      w: it.width,
      size: Math.hypot(t[2], t[3]) || it.height,
      eol: it.hasEOL,
      face: it.fontName,
    });
  }
  return { lines: itemsToLines(items), w: vp.width, h: vp.height };
}

async function renderForOcr(page: PDFPageProxy): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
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
  return { canvas, scale };
}

export async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  return pdfjs.getDocument({
    data: new Uint8Array(data.slice(0)),
    cMapUrl: assetBase() + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetBase() + 'standard_fonts/',
  }).promise;
}

export async function extractPdf(
  data: ArrayBuffer,
  onProgress: (p: ExtractProgress) => void,
  onOcrNeeded?: (pages: number) => void,
  /** Scanned pages that were already recognised: used as they are, so reading the file again does not scan them again. */
  reuseOcr?: Map<number, PageText>,
  /** Lets the user stop a long recognition; the import then fails with an AbortError. */
  signal?: AbortSignal,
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
    const sizes: { w: number; h: number }[] = [];
    for (let i = 1; i <= total; i++) {
      onProgress({ phase: 'text', page: i, total, message: `Reading text: page ${i} of ${total}` });
      const page = await pdf.getPage(i);
      const { lines, w, h } = await pageLines(page);
      allLines.push(lines);
      sizes.push({ w, h });
      page.cleanup();
    }

    const cleaned = removeHeadersFooters(allLines, sizes.map((s) => s.h));
    const pages: PageText[] = cleaned.map((lines, i) => {
      const paras = linesToParagraphsWithRuns(lines);
      const H = sizes[i].h;
      return {
        page: i + 1,
        paragraphs: paras.map((p) => p.text),
        w: sizes[i].w,
        h: H,
        runs: packRuns(paras, (r) => [r.x, H - r.y - r.size * ASCENT, r.w, r.size * BOX]),
      };
    });

    // Pages with (almost) no text but with pictures are probably scanned.
    const needOcr: number[] = [];
    let reused = 0;
    for (const p of pages) {
      const chars = p.paragraphs.join('').length;
      if (chars < 20) {
        const page = await pdf.getPage(p.page);
        const has = await pageHasImages(page);
        page.cleanup();
        const old = reuseOcr?.get(p.page);
        if (has && old && old.ocr) {
          pages[p.page - 1] = { ...old, page: p.page, w: sizes[p.page - 1].w, h: sizes[p.page - 1].h };
          reused++;
        } else if (has) needOcr.push(p.page);
      }
    }

    if (needOcr.length > 0) {
      onOcrNeeded?.(needOcr.length);
      const { ocrCanvas } = await import('./ocr');
      const began = Date.now();
      for (let k = 0; k < needOcr.length; k++) {
        if (signal?.aborted) throw new DOMException('Recognition stopped', 'AbortError');
        const n = needOcr[k];
        // After a few pages the pace is known well enough to say how long is left.
        const perPage = k >= 2 ? (Date.now() - began) / k : 0;
        const left = perPage > 0 ? Math.round((perPage * (needOcr.length - k)) / 60000) : 0;
        const label = `Recognising scanned page ${k + 1} of ${needOcr.length} (page ${n})${left >= 1 ? ` · about ${left} min left` : ''}`;
        onProgress({ phase: 'ocr', page: k + 1, total: needOcr.length, pageProgress: 0, message: label });
        const base = { page: n, ocr: true, w: sizes[n - 1].w, h: sizes[n - 1].h };
        let ocr: Awaited<ReturnType<typeof ocrCanvas>>;
        let scale = 1;
        try {
          const page = await pdf.getPage(n);
          const r = await renderForOcr(page);
          scale = r.scale;
          page.cleanup();
          ocr = await ocrCanvas(r.canvas, (pp) =>
            onProgress({ phase: 'ocr', page: k + 1, total: needOcr.length, pageProgress: pp, message: label }),
          );
          r.canvas.width = r.canvas.height = 0;
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') throw e;
          // One page that cannot be recognised must not lose the whole book: it stays empty.
          console.warn('[extract] could not recognise page', n, e);
          pages[n - 1] = { ...base, paragraphs: [] };
          continue;
        }
        if (ocr.lines.length) {
          const paras = ocrLinesToParagraphsWithRuns(ocr.lines);
          pages[n - 1] = {
            ...base,
            paragraphs: paras.map((p) => p.text),
            // OCR boxes are in image pixels (y = -bottom): convert to page units.
            runs: packRuns(paras, (r) => [r.x / scale, (-r.y - r.size) / scale, r.w / scale, r.size / scale]),
          };
        } else {
          pages[n - 1] = { ...base, paragraphs: ocrTextToParagraphs(ocr.text) };
        }
      }
    }

    return { title, pageCount: total, pages, ocrPages: needOcr.length + reused, cover: await renderCover(pdf) };
  } finally {
    await pdf.destroy();
  }
}

// Writes the user's highlights into a copy of the original PDF as real PDF
// highlight annotations (with their notes), so they show in any PDF reader.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { colorOf, compareAnnotations } from './annotations';
import type { Geometry } from './geometry';
import type { Annotation } from './types';

export class ProtectedPdfError extends Error {}

const num = (n: number) => (Math.round(n * 100) / 100).toString();

export async function exportHighlightedPdf(
  original: ArrayBuffer,
  pdf: PDFDocumentProxy,
  geo: Geometry,
  annotations: Annotation[],
): Promise<Uint8Array> {
  const { PDFDocument, PDFHexString, PDFString } = await import('pdf-lib');
  let doc;
  try {
    doc = await PDFDocument.load(original, { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test((e as Error).message)) throw new ProtectedPdfError('This PDF is protected, so highlights cannot be written into it.');
    throw e;
  }
  const ctx = doc.context;
  const pages = doc.getPages();

  for (const a of [...annotations].sort(compareAnnotations)) {
    const { rgb } = colorOf(a.color);
    for (const [pageNo, rects] of geo.rangeRects(a.ranges)) {
      const page = pages[pageNo - 1];
      if (!page || rects.length === 0) continue;
      // Our rectangles are in the page as displayed; PDF annotations use the
      // page's own coordinate system, so convert each corner back.
      const vp = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
      const quads: number[] = [];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      let ops = `/GS0 gs ${num(rgb[0])} ${num(rgb[1])} ${num(rgb[2])} rg\n`;
      for (const r of rects) {
        const tl = vp.convertToPdfPoint(r.x, r.top);
        const tr = vp.convertToPdfPoint(r.x + r.w, r.top);
        const bl = vp.convertToPdfPoint(r.x, r.top + r.h);
        const br = vp.convertToPdfPoint(r.x + r.w, r.top + r.h);
        quads.push(tl[0], tl[1], tr[0], tr[1], bl[0], bl[1], br[0], br[1]);
        for (const [x, y] of [tl, tr, bl, br]) {
          x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
        ops += `${num(tl[0])} ${num(tl[1])} m ${num(tr[0])} ${num(tr[1])} l ${num(br[0])} ${num(br[1])} l ${num(bl[0])} ${num(bl[1])} l h f\n`;
      }
      // The appearance: filled shapes blended like a highlighter pen, so the
      // text underneath stays readable in every viewer.
      const appearance = ctx.register(ctx.stream(ops, {
        Type: 'XObject',
        Subtype: 'Form',
        FormType: 1,
        BBox: [x0, y0, x1, y1],
        Resources: { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply', ca: 1, CA: 1 } } },
        Group: { S: 'Transparency' },
      }));
      const when = PDFString.fromDate(new Date(a.updatedAt));
      const annot = ctx.register(ctx.obj({
        Type: 'Annot',
        Subtype: 'Highlight',
        Rect: [x0, y0, x1, y1],
        QuadPoints: quads.map((q) => Math.round(q * 100) / 100),
        C: rgb,
        F: 4, // print
        NM: PDFString.of(a.id),
        T: PDFString.of('ReadAloud'),
        Contents: PDFHexString.fromText(a.comment.trim()),
        M: when,
        CreationDate: PDFString.fromDate(new Date(a.createdAt)),
        AP: { N: appearance },
        P: page.ref,
      }));
      page.node.addAnnot(annot);
    }
  }
  return doc.save();
}

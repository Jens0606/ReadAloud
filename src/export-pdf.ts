// Writes the user's marks into a copy of the original PDF as real PDF
// annotations (highlights, underlines, strike-throughs, pen drawings and
// sticky notes, with their comments), so they show in any PDF reader.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { compareAnnotations } from './annotations';
import { rgbOf, shownColor } from './colors';
import type { Geometry } from './geometry';
import { kindOf, type Annotation } from './types';

export class ProtectedPdfError extends Error {}

const num = (n: number) => (Math.round(n * 100) / 100).toString();
const SUBTYPE = { highlight: 'Highlight', underline: 'Underline', strike: 'StrikeOut' } as const;
/** Size of a sticky note's icon on the exported page, in points. */
const NOTE = 20;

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
    if (/encrypt/i.test((e as Error).message)) throw new ProtectedPdfError('This PDF is protected, so your marks cannot be written into it.');
    throw e;
  }
  const ctx = doc.context;
  const pages = doc.getPages();
  const viewports = new Map<number, { convertToPdfPoint(x: number, y: number): number[] }>();
  const viewportOf = async (pageNo: number) => {
    let vp = viewports.get(pageNo);
    if (!vp) {
      vp = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
      viewports.set(pageNo, vp);
    }
    return vp;
  };

  for (const a of [...annotations].sort(compareAnnotations)) {
    const kind = kindOf(a);
    const rgb = rgbOf(shownColor(kind, a.color));
    const color = `${num(rgb[0])} ${num(rgb[1])} ${num(rgb[2])}`;
    // What every kind of annotation has in common.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Dict = Record<string, any>;
    const common = (page: Dict): Dict => ({
      Type: 'Annot',
      C: rgb,
      F: 4, // print
      NM: PDFString.of(a.id),
      T: PDFString.of('ReadAloud'),
      Contents: PDFHexString.fromText(a.comment.trim()),
      M: PDFString.fromDate(new Date(a.updatedAt)),
      CreationDate: PDFString.fromDate(new Date(a.createdAt)),
      P: page.ref,
    });
    const form = (ops: string, box: number[], resources: Dict = {}, extra: Dict = {}) =>
      ctx.register(ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: box, Resources: resources, ...extra }));

    if (kind === 'ink') {
      const page = pages[a.page - 1];
      const s = a.stroke;
      if (!page || !s || s.pts.length < 2) continue;
      // Our points are in the page as displayed; PDF annotations use the
      // page's own coordinate system, so convert each one back.
      const vp = await viewportOf(a.page);
      const pts: number[] = [];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i + 1 < s.pts.length; i += 2) {
        const [x, y] = vp.convertToPdfPoint(s.pts[i], s.pts[i + 1]);
        pts.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      if (pts.length === 2) pts.push(pts[0] + 0.01, pts[1]); // a dot
      const pad = s.w / 2 + 1;
      const box = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
      let ops = `${color} RG ${num(s.w)} w 1 J 1 j\n${num(pts[0])} ${num(pts[1])} m\n`;
      for (let i = 2; i + 1 < pts.length; i += 2) ops += `${num(pts[i])} ${num(pts[i + 1])} l\n`;
      ops += 'S\n';
      const ink: Dict = { ...common(page), Subtype: 'Ink', Rect: box, InkList: [pts], BS: { W: s.w }, AP: { N: form(ops, box) } };
      page.node.addAnnot(ctx.register(ctx.obj(ink)));
      continue;
    }

    if (kind === 'note') {
      const page = pages[a.page - 1];
      if (!page || !a.at) continue;
      const vp = await viewportOf(a.page);
      const [x, y] = vp.convertToPdfPoint(a.at.x, a.at.y);
      const box = [x, y - NOTE, x + NOTE, y];
      // A small note with a folded corner and three lines of "writing".
      const ops =
        `${color} rg 0.25 0.25 0.25 RG 0.8 w\n` +
        `${num(x + 1)} ${num(y - 1)} m ${num(x + NOTE - 1)} ${num(y - 1)} l ${num(x + NOTE - 1)} ${num(y - NOTE + 7)} l ` +
        `${num(x + NOTE - 7)} ${num(y - NOTE + 1)} l ${num(x + 1)} ${num(y - NOTE + 1)} l h B\n` +
        `${num(x + 5)} ${num(y - 6)} m ${num(x + NOTE - 5)} ${num(y - 6)} l ${num(x + 5)} ${num(y - 10)} m ${num(x + NOTE - 5)} ${num(y - 10)} l ` +
        `${num(x + 5)} ${num(y - 14)} m ${num(x + NOTE - 9)} ${num(y - 14)} l S\n`;
      const note: Dict = {
        ...common(page), Subtype: 'Text', Rect: box, Name: 'Note', Open: false, F: 4 + 8 + 16, // print, same size at any zoom
        AP: { N: form(ops, box) },
      };
      page.node.addAnnot(ctx.register(ctx.obj(note)));
      continue;
    }

    for (const [pageNo, rects] of geo.rangeRects(a.ranges)) {
      const page = pages[pageNo - 1];
      if (!page || rects.length === 0) continue;
      const vp = await viewportOf(pageNo);
      const quads: number[] = [];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      let ops = kind === 'highlight' ? `/GS0 gs ${color} rg\n` : `${color} RG\n`;
      for (const r of rects) {
        const tl = vp.convertToPdfPoint(r.x, r.top);
        const tr = vp.convertToPdfPoint(r.x + r.w, r.top);
        const bl = vp.convertToPdfPoint(r.x, r.top + r.h);
        const br = vp.convertToPdfPoint(r.x + r.w, r.top + r.h);
        quads.push(tl[0], tl[1], tr[0], tr[1], bl[0], bl[1], br[0], br[1]);
        for (const [x, y] of [tl, tr, bl, br]) {
          x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
        if (kind === 'highlight') {
          ops += `${num(tl[0])} ${num(tl[1])} m ${num(tr[0])} ${num(tr[1])} l ${num(br[0])} ${num(br[1])} l ${num(bl[0])} ${num(bl[1])} l h f\n`;
        } else {
          // A line under the words, or through their middle (same places as on screen).
          const f = kind === 'underline' ? 0.87 : 0.56;
          const a1 = vp.convertToPdfPoint(r.x, r.top + r.h * f);
          const a2 = vp.convertToPdfPoint(r.x + r.w, r.top + r.h * f);
          ops += `${num(Math.max(0.7, r.h * 0.065))} w ${num(a1[0])} ${num(a1[1])} m ${num(a2[0])} ${num(a2[1])} l S\n`;
        }
      }
      // A highlight is filled shapes blended like a highlighter pen, so the
      // text underneath stays readable in every viewer.
      const appearance = kind === 'highlight'
        ? form(ops, [x0, y0, x1, y1], { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply', ca: 1, CA: 1 } } }, { Group: { S: 'Transparency' } })
        : form(ops, [x0, y0, x1, y1]);
      const mark: Dict = {
        ...common(page),
        Subtype: SUBTYPE[kind as keyof typeof SUBTYPE],
        Rect: [x0, y0, x1, y1],
        QuadPoints: quads.map((q) => Math.round(q * 100) / 100),
        AP: { N: appearance },
      };
      page.node.addAnnot(ctx.register(ctx.obj(mark)));
    }
  }
  return doc.save();
}

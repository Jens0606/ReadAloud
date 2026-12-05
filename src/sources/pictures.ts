// Photos of pages (from the camera or the gallery) become one PDF with a
// picture per page. That PDF then goes the same way as any scanned PDF: its
// text is recognised (OCR), and the page view shows the photos.
import { PDFDocument } from 'pdf-lib';
import { SourceError } from './docx';

/** The longest side a page picture keeps: plenty for recognising text, small enough to store. */
const MAX_SIDE = 2200;
/** The width of a page in the PDF, in points (A4). */
const PAGE_W = 595.28;

export function isPicture(file: { type: string; name: string }): boolean {
  return /^image\/(jpeg|png|webp|gif|bmp|heic|heif)$/i.test(file.type) || (!file.type && /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name)) || /\.(jpe?g|png|webp)$/i.test(file.name);
}

/** One photo as a JPEG of a sensible size, upright as it was taken. */
async function pagePicture(file: Blob): Promise<{ jpeg: Uint8Array; w: number; h: number }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new SourceError('One of the pictures could not be read. Photos saved as JPEG or PNG work.');
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    if (!ctx) throw new SourceError('The pictures could not be prepared on this device.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), w, h };
  } finally {
    bmp.close();
  }
}

/** The pictures, in the order given, as the pages of one PDF. */
export async function picturesToPdf(pictures: Blob[], title: string, onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
  if (pictures.length === 0) throw new SourceError('No pictures were chosen.');
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('ReadAloud');
  for (const [i, picture] of pictures.entries()) {
    onProgress?.(i, pictures.length);
    const { jpeg, w, h } = await pagePicture(picture);
    const image = await pdf.embedJpg(jpeg);
    const height = (PAGE_W * h) / w;
    pdf.addPage([PAGE_W, height]).drawImage(image, { x: 0, y: 0, width: PAGE_W, height });
  }
  onProgress?.(pictures.length, pictures.length);
  return pdf.save();
}

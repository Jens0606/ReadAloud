import { createWorker, OEM, type Worker } from 'tesseract.js';
import type { OcrLine } from './textlayout';
import { isApp } from './platform';

const base = import.meta.env.BASE_URL + 'ocr/';

let workerP: Promise<Worker> | null = null;
let progressCb: ((p: number) => void) | null = null;

/** Starts the OCR engine. Everything is loaded from this site, nothing external. */
export function getOcrWorker(): Promise<Worker> {
  if (!workerP) {
    workerP = createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: base + 'worker.min.js',
      corePath: base,
      langPath: base,
      // Android's packaging unzips .gz assets, so the app ships eng.traineddata.
      gzip: !isApp,
      workerBlobURL: false,
      logger: (m) => {
        if (m.status === 'recognizing text' && progressCb) progressCb(m.progress);
      },
    });
    workerP.catch(() => (workerP = null));
  }
  return workerP;
}

export async function ocrCanvas(
  canvas: HTMLCanvasElement,
  onProgress?: (p: number) => void,
): Promise<{ text: string; lines: OcrLine[] }> {
  const w = await getOcrWorker();
  progressCb = onProgress ?? null;
  try {
    const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
    const lines: OcrLine[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs)
        for (const l of p.lines) {
          lines.push({
            text: l.text,
            conf: l.confidence,
            ...l.bbox,
            words: (l.words ?? []).map((w) => ({ text: w.text, ...w.bbox })),
          });
        }
    return { text: data.text, lines };
  } finally {
    progressCb = null;
  }
}

export async function stopOcr() {
  if (workerP) {
    const w = await workerP.catch(() => null);
    workerP = null;
    await w?.terminate();
  }
}

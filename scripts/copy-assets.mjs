// Copies the OCR engine (Tesseract) and the built-in voice engine (Piper
// phonemizer + ONNX Runtime) into public/ so the app never needs to contact
// another website to do OCR or speak.
import { mkdirSync, copyFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';

const pub = join(process.cwd(), 'public');
const pkg = (name) => join(process.cwd(), 'node_modules', name);

function copyAll(outDir, files) {
  mkdirSync(outDir, { recursive: true });
  for (const [src, name] of files) copyFileSync(src, join(outDir, name));
}

copyAll(join(pub, 'ocr'), [
  [join(pkg('tesseract.js'), 'dist', 'worker.min.js'), 'worker.min.js'],
  [join(pkg('tesseract.js-core'), 'tesseract-core-lstm.wasm.js'), 'tesseract-core-lstm.wasm.js'],
  [join(pkg('tesseract.js-core'), 'tesseract-core-simd-lstm.wasm.js'), 'tesseract-core-simd-lstm.wasm.js'],
  [join(pkg('@tesseract.js-data/eng'), '4.0.0_best_int', 'eng.traineddata.gz'), 'eng.traineddata.gz'],
]);

const piper = join(pkg('@diffusionstudio/piper-wasm'), 'build');
const ort = join(pkg('onnxruntime-web'), 'dist');
copyAll(join(pub, 'tts'), [
  [join(piper, 'piper_phonemize.js'), 'piper_phonemize.js'],
  [join(piper, 'piper_phonemize.wasm'), 'piper_phonemize.wasm'],
  [join(piper, 'piper_phonemize.data'), 'piper_phonemize.data'],
  [join(ort, 'ort.wasm.min.js'), 'ort.wasm.min.js'],
  [join(ort, 'ort-wasm-simd-threaded.mjs'), 'ort-wasm-simd-threaded.mjs'],
  [join(ort, 'ort-wasm-simd-threaded.wasm'), 'ort-wasm-simd-threaded.wasm'],
  [join(ort, 'ort-wasm-simd-threaded.jsep.wasm'), 'ort-wasm-simd-threaded.jsep.wasm'],
  [join(ort, 'ort-wasm-simd-threaded.jsep.mjs'), 'ort-wasm-simd-threaded.jsep.mjs'],
  [join(process.cwd(), 'src', 'tts', 'piper-worker.js'), 'piper-worker.js'],
]);
// pdf.js needs these to draw PDFs that do not embed their fonts/character maps.
const pdfjs = pkg('pdfjs-dist');
cpSync(join(pdfjs, 'cmaps'), join(pub, 'pdfjs', 'cmaps'), { recursive: true });
cpSync(join(pdfjs, 'standard_fonts'), join(pub, 'pdfjs', 'standard_fonts'), { recursive: true });
console.log('OCR, voice engine and PDF assets copied to public/');

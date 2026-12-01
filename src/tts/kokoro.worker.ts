/// <reference lib="webworker" />
// Kokoro neural voice, running entirely on the device in a worker.
// Model and voice files are served by ReadAloud itself and kept in Cache Storage.
import type * as OrtType from 'onnxruntime-web';
import { phonemize as espeak } from 'phonemizer';
import { kokoroPhonemize } from './kokoro-text';
import { VOCAB } from './kokoro-vocab';

declare const self: DedicatedWorkerGlobalScope;

const CACHE = 'readaloud-voices-v1';
const SAMPLE_RATE = 24000;
const FRAME_RATE = 40; // duration units per second (timestamped model)
const STYLE_DIM = 256;

type Ort = typeof OrtType;
let ort: Ort;
let session: OrtType.InferenceSession | null = null;
let modelUrl = '';
let backend: 'webgpu' | 'wasm' = 'wasm';
let idsName = 'input_ids';
let waveName = 'waveform';
const styles = new Map<string, Float32Array>();

function post(msg: any, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

async function cachedBlob(url: string, onProgress?: (l: number, t: number) => void): Promise<Blob> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.blob();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const blob = new Blob(chunks as BlobPart[]);
  try {
    await cache.put(url, new Response(blob, { headers: { 'Content-Length': String(blob.size) } }));
  } catch (e) {
    // Not enough storage to keep it: still usable now, downloaded again next time.
    console.warn('[voice] could not store', url, e);
  }
  return blob;
}

interface LoadMsg {
  /** q8 model, runs on the processor (WASM) */
  model: string;
  /** full-precision model for the graphics chip (WebGPU) */
  modelGpu: string;
  voice: string;
  ortBase: string;
  backend: 'webgpu' | 'wasm';
}

async function createSession(m: LoadMsg, which: 'webgpu' | 'wasm', progress: (p: string) => (l: number, t: number) => void) {
  const url = which === 'webgpu' ? m.modelGpu : m.model;
  if (session && modelUrl === url) return;
  if (which === 'webgpu') {
    ort = (await import('onnxruntime-web/webgpu')) as unknown as Ort;
    const wasm = await cachedBlob(m.ortBase + 'ort-wasm-simd-threaded.jsep.wasm', progress('engine-ort'));
    ort.env.wasm.wasmPaths = { mjs: m.ortBase + 'ort-wasm-simd-threaded.jsep.mjs', wasm: URL.createObjectURL(wasm) } as any;
  } else {
    ort = (await import('onnxruntime-web/wasm')) as unknown as Ort;
    const wasm = await cachedBlob(m.ortBase + 'ort-wasm-simd-threaded.wasm', progress('engine-ort'));
    ort.env.wasm.wasmPaths = { mjs: m.ortBase + 'ort-wasm-simd-threaded.mjs', wasm: URL.createObjectURL(wasm) } as any;
  }
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  const model = await cachedBlob(url, progress('model'));
  post({ type: 'progress', part: 'starting', loaded: 1, total: 1 });
  session = await ort.InferenceSession.create(new Uint8Array(await model.arrayBuffer()), {
    executionProviders: [which],
    graphOptimizationLevel: 'all',
  });
  // Different exports name their inputs/outputs differently.
  idsName = session.inputNames.find((n) => n !== 'style' && n !== 'speed') ?? 'input_ids';
  waveName = session.outputNames.find((n) => n !== 'durations') ?? 'waveform';
  modelUrl = url;
  backend = which;
}

async function load(m: LoadMsg) {
  const progress = (part: string) => (loaded: number, total: number) => post({ type: 'progress', part, loaded, total });
  if (!styles.has(m.voice)) {
    const blob = await cachedBlob(m.voice, progress('voice'));
    styles.set(m.voice, new Float32Array(await blob.arrayBuffer()));
  }
  let which = m.backend;
  for (;;) {
    try {
      await createSession(m, which, progress);
      // Warm up, and check the graphics chip produced real audio.
      const w = await synth('Ready to read.', m.voice);
      let peak = 0;
      for (const x of w.pcm) if (Number.isFinite(x)) peak = Math.max(peak, Math.abs(x)); else { peak = 0; break; }
      if (peak < 0.01) throw new Error('The voice produced silence');
      post({ type: 'backend', backend, rtf: w.ms / 1000 / (w.pcm.length / SAMPLE_RATE) });
      return;
    } catch (e) {
      if (which === 'webgpu') {
        // Graphics chip not usable: fall back to the processor.
        session = null;
        modelUrl = '';
        which = 'wasm';
        post({ type: 'notice', message: `Graphics acceleration unavailable (${(e as Error).message}); using the processor.` });
        continue;
      }
      throw e;
    }
  }
}

function tokenize(phonemes: string): number[] {
  const ids = [0];
  for (const ch of phonemes) {
    const id = VOCAB[ch];
    if (id !== undefined) ids.push(id);
    if (ids.length >= 511) break;
  }
  ids.push(0);
  return ids;
}

async function synth(text: string, voiceUrl: string) {
  const t0 = performance.now();
  const lang = /\/b[fm]_/.test(voiceUrl) ? 'b' : 'a';
  const phonemes = await kokoroPhonemize(text, lang, espeak);
  const ids = tokenize(phonemes);
  const style = styles.get(voiceUrl)!;
  const n = Math.min(Math.max(ids.length - 2, 0), 509);
  const feeds: Record<string, OrtType.Tensor> = {
    [idsName]: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    style: new ort.Tensor('float32', style.slice(n * STYLE_DIM, (n + 1) * STYLE_DIM), [1, STYLE_DIM]),
    speed: new ort.Tensor('float32', Float32Array.from([1]), [1]),
  };
  const out = await session!.run(feeds);
  const wave = out[waveName].data as Float32Array;
  const pcm = new Float32Array(wave);

  // Per-word timings: exact when the model reports durations, otherwise the
  // phoneme count per word is used as a weight.
  const durs = out.durations ? Array.from(out.durations.data as ArrayLike<number | bigint>, Number) : null;
  const words: number[] = [];
  const wordTimes: [number, number][] = [];
  let count = 0;
  let t = durs ? durs[0] / FRAME_RATE : 0; // leading pad token
  let start = -1;
  const chars = [...phonemes].filter((c) => VOCAB[c] !== undefined);
  chars.forEach((c, i) => {
    const d = durs ? (durs[i + 1] ?? 0) / FRAME_RATE : 0;
    if (c === ' ') {
      if (count) { words.push(count); wordTimes.push([start, t]); }
      count = 0;
      start = -1;
    } else if (!/[;:,.!?¡¿—…"«»“”()]/.test(c)) {
      if (start < 0) start = t;
      count++;
    }
    t += d;
  });
  if (count) { words.push(count); wordTimes.push([start, t]); }
  return { pcm, sampleRate: SAMPLE_RATE, words, wordTimes: durs ? wordTimes : undefined, ms: performance.now() - t0 };
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      await load(m);
      post({ type: 'loaded', id: m.id });
    } else if (m.type === 'synth') {
      if (!session) throw new Error('Voice not loaded');
      if (!styles.has(m.voice)) throw new Error('Voice not loaded');
      const r = await synth(m.text, m.voice);
      post({ type: 'audio', id: m.id, ...r }, [r.pcm.buffer]);
    }
  } catch (err) {
    post({ type: 'error', id: m.id, message: String((err as Error)?.message ?? err) });
  }
};

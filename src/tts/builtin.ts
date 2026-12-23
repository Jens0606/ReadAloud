// Main-thread side of the built-in voices: voice catalogue, download status,
// choosing the fastest way to run them, and a queue in front of the workers.

export interface BuiltinVoice {
  id: string;
  name: string;
  accent: string;
  gender: string;
  /** Download size of this voice alone (Kokoro voices also need the shared model). */
  bytes: number;
  sampleRate: number;
  /** 'kokoro' = natural voices; 'piper' = light voices */
  family: 'kokoro' | 'piper';
  /** Kokoro: file name of the voice style, e.g. af_heart */
  style?: string;
  recommended?: boolean;
}

export const VOICE_CACHE = 'readaloud-voices-v1';
const BASE = import.meta.env.BASE_URL;
const ttsBase = () => new URL(BASE + 'tts/', location.href).href;
// In the Android app, voice files are downloaded from the website.
export const voicesBase = () => (import.meta.env.VITE_VOICES_BASE as string) || new URL(BASE + 'voices/', location.href).href;
/** Size of the shared Piper engine files (phonemizer + ONNX runtime), downloaded once. */
export const ENGINE_BYTES = 30_000_000;
/** Size of the shared Kokoro model + runtime, downloaded once. The
 *  full-precision model is used everywhere: in browsers it runs about twice
 *  as fast as the compressed (q8) one, on the processor and graphics chip. */
export const KOKORO_BYTES = 345_000_000;
/** Older compressed model; only deleted for tablets that downloaded it. */
const kokoroCpuUrl = () => voicesBase() + 'kokoro/model.onnx';
const kokoroGpuUrl = () => voicesBase() + 'kokoro/model-fp32.onnx';
/** Smaller, quicker copy of the model for the app's "Faster" voice engine setting. */
const kokoroQ8Url = () => voicesBase() + 'kokoro/model-q8.onnx';
export const KOKORO_Q8_BYTES = 95_000_000;
/** The model copy the app's native engine should have, as set in Settings. */
const nativeModelUrl = () => (settings().voiceModel === 'fast' ? kokoroQ8Url() : kokoroGpuUrl());

let gpu: Promise<boolean> | null = null;
/** True if this device can run the natural voices on its graphics chip. */
export function hasWebGPU(): Promise<boolean> {
  if (!gpu) {
    gpu = (async () => {
      try {
        const nav = navigator as any;
        if (!nav.gpu) return false;
        const adapter = await nav.gpu.requestAdapter();
        return !!adapter;
      } catch {
        return false;
      }
    })();
  }
  return gpu;
}
export type Backend = 'webgpu' | 'wasm';
import { isApp } from '../platform';
import { settings } from '../settings';
import { Prep } from './native-plugin';

/** In the Android app the natural (Kokoro) voices run natively, not in the web layer. */
const nativeKokoro = isApp;
export const kokoroStyleName = (voiceId: string) => voiceId.replace(/^kokoro-/, '');
export const isNativeVoice = (voiceId: string | null | undefined) => nativeKokoro && !!voiceId && voiceId.startsWith('kokoro-');

async function nativeReady(v: BuiltinVoice): Promise<boolean> {
  try {
    const r = await Prep.voiceReady({ voice: v.style ?? kokoroStyleName(v.id) });
    return r.model && r.voice;
  } catch {
    return false;
  }
}
// v2: re-measured after switching the processor to the full-precision model.
const PREF_KEY = 'readaloud.kokoroBackend.v2';
const BAD_KEY = 'readaloud.kokoroBad.v2';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ignore */ } },
};

/** Processor speed is only competitive when the page may use several cores. */
const multiCore = () => self.crossOriginIsolated && (navigator.hardwareConcurrency || 1) >= 4;

/**
 * Order in which to try running the natural voices. The one measured
 * fastest on this device comes first; otherwise many processor cores, then
 * the graphics chip.
 */
export async function backendOrder(): Promise<Backend[]> {
  const bad = store.get(BAD_KEY);
  const all: Backend[] = [];
  const gpuOk = await hasWebGPU();
  const pref = store.get(PREF_KEY) as Backend | null;
  if (pref) all.push(pref);
  if (multiCore()) all.push('wasm');
  if (gpuOk) all.push('webgpu');
  all.push('wasm');
  const order = [...new Set(all)].filter((b) => b !== bad && (b !== 'webgpu' || gpuOk));
  return order.length ? order : ['wasm'];
}

const modelUrl = (_b: Backend) => kokoroGpuUrl();
const kokoroVoiceUrl = (v: BuiltinVoice) => voicesBase() + `kokoro/${v.style}.bin`;

let catalogue: Promise<BuiltinVoice[]> | null = null;

export function listBuiltinVoices(): Promise<BuiltinVoice[]> {
  if (!catalogue) {
    const url = voicesBase() + 'index.json';
    catalogue = fetch(url, { cache: 'no-cache' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const copy = r.clone();
        caches.open(VOICE_CACHE).then((c) => c.put(url, copy)).catch(() => {});
        return r.json();
      })
      .catch(async () => {
        const hit = await caches.open(VOICE_CACHE).then((c) => c.match(url)).catch(() => undefined);
        return hit ? hit.json() : [];
      });
    catalogue.then((v) => { if (v.length === 0) catalogue = null; });
  }
  return catalogue;
}

async function cached(url: string): Promise<boolean> {
  try {
    const c = await caches.open(VOICE_CACHE);
    return !!(await c.match(url));
  } catch {
    return false;
  }
}

export async function findVoice(id: string | null): Promise<BuiltinVoice | null> {
  if (!id) return null;
  return (await listBuiltinVoices()).find((v) => v.id === id) ?? null;
}

export async function isInstalled(id: string): Promise<boolean> {
  const v = await findVoice(id);
  if (!v) return false;
  if (v.family === 'kokoro') {
    if (nativeKokoro) return nativeReady(v);
    return (await cached(kokoroGpuUrl())) && (await cached(kokoroVoiceUrl(v)));
  }
  return cached(voicesBase() + id + '.onnx');
}

/** Bytes still to download before this voice can be used. */
export async function downloadSize(v: BuiltinVoice): Promise<number> {
  if (await isInstalled(v.id)) return 0;
  if (v.family === 'kokoro') {
    const model = nativeKokoro
      ? (await Prep.voiceReady({ voice: v.style ?? '' }).catch(() => ({ model: false }))).model
      : await cached(kokoroGpuUrl());
    return v.bytes + (model ? 0 : KOKORO_BYTES);
  }
  const engineReady = (await cached(ttsBase() + 'piper_phonemize.data')) && (await cached(ttsBase() + 'ort-wasm-simd-threaded.wasm'));
  return v.bytes + (engineReady ? 0 : ENGINE_BYTES);
}

export async function removeVoice(id: string) {
  const v = await findVoice(id);
  const c = await caches.open(VOICE_CACHE);
  if (v?.family === 'kokoro') {
    const others = (await listBuiltinVoices()).filter((x) => x.family === 'kokoro' && x.id !== id);
    if (nativeKokoro) {
      // Remove the shared model too when no natural voice is left.
      let any = false;
      for (const o of others) if (await nativeReady(o)) any = true;
      await Prep.deleteVoiceFiles({ voice: v.style ?? kokoroStyleName(v.id), model: !any }).catch(() => {});
    } else {
      await c.delete(kokoroVoiceUrl(v));
      let any = false;
      for (const o of others) if (await cached(kokoroVoiceUrl(o))) any = true;
      if (!any) {
        await c.delete(kokoroCpuUrl());
        await c.delete(kokoroGpuUrl());
      }
    }
  } else {
    await c.delete(voicesBase() + id + '.onnx');
    await c.delete(voicesBase() + id + '.onnx.json');
  }
  if (engine.loadedVoice === id) engine.reset();
}

export interface SynthResult {
  pcm: Float32Array;
  sampleRate: number;
  /** phoneme count per spoken word, from the phonemizer */
  words: number[];
  /** exact [start, end] seconds per spoken word, when the voice reports them */
  wordTimes?: [number, number][];
  ms: number;
}


type Family = 'kokoro' | 'piper';
interface Call { resolve: (v: any) => void; reject: (e: Error) => void; family: Family; idleMs: number }
interface Job { text: string; resolve: (r: SynthResult) => void; reject: (e: Error) => void }

/**
 * Runs the built-in voices in background workers. Sentences are synthesised
 * strictly one at a time (graphics engines can stall when given several jobs
 * at once), the sentence needed now jumps the queue, and a worker that stops
 * responding is restarted.
 */
class VoiceEngine {
  private workers = new Map<Family, Worker>();
  private lastActivity = new Map<Family, number>();
  private pending = new Map<number, Call>();
  private seq = 0;
  private loading: Promise<void> | null = null;
  private loadingVoice: string | null = null;
  private voice: BuiltinVoice | null = null;
  loadedVoice: string | null = null;
  /** 'webgpu' (graphics chip) or 'wasm' (processor) for natural voices in the browser. */
  backend: Backend | null = null;
  /** seconds of computing per second of speech (lower is faster) */
  rtf: number | null = null;
  /** threads used on the processor */
  threads = 1;
  private progressCb: ((loaded: number, total: number, part: string) => void) | null = null;
  private parts = new Map<string, [number, number]>();
  private queue: Job[] = [];
  private busy = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  private worker(family: Family): Worker {
    let w = this.workers.get(family);
    if (!w) {
      w = family === 'kokoro'
        ? new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' })
        : new Worker(ttsBase() + 'piper-worker.js');
      w.onmessage = (e) => {
        this.lastActivity.set(family, Date.now());
        this.onMessage(e.data);
      };
      w.onerror = (e) => this.killWorker(family, new Error(e.message || 'Voice engine crashed'));
      this.workers.set(family, w);
      this.lastActivity.set(family, Date.now());
    }
    if (!this.watchdog) this.watchdog = setInterval(() => this.checkStalled(), 2000);
    return w;
  }

  /** A worker that has been silent too long while we wait for it is restarted. */
  private checkStalled() {
    const now = Date.now();
    for (const [, call] of this.pending) {
      const last = this.lastActivity.get(call.family) ?? now;
      if (now - last > call.idleMs) {
        this.killWorker(call.family, new Error('timeout'));
        return;
      }
    }
  }

  private killWorker(family: Family, err: Error) {
    this.workers.get(family)?.terminate();
    this.workers.delete(family);
    for (const [id, call] of [...this.pending]) {
      if (call.family === family) {
        this.pending.delete(id);
        call.reject(err);
      }
    }
    if (this.voice?.family === family) {
      this.loadedVoice = null;
      this.loading = null;
    }
  }

  private onMessage(m: any) {
    if (m.type === 'progress') {
      this.parts.set(m.part, [m.loaded, m.total]);
      let l = 0, t = 0;
      this.parts.forEach(([a, b]) => { l += a; t += b || a; });
      this.progressCb?.(l, t, m.part);
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.type === 'error') p.reject(new Error(m.message));
    else p.resolve(m);
  }

  private call<T>(family: Family, msg: Record<string, unknown>, idleMs: number): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, family, idleMs });
      this.lastActivity.set(family, Date.now());
      this.worker(family).postMessage({ ...msg, id });
    });
  }

  private kokoroLoad(v: BuiltinVoice, backend: Backend) {
    return {
      type: 'load',
      model: modelUrl(backend),
      backend,
      voice: kokoroVoiceUrl(v),
      ortBase: ttsBase(),
    };
  }

  /** App: the voice model copy was switched in Settings; makes sure the chosen copy is downloaded. */
  redownload(voiceId: string, onProgress?: (loaded: number, total: number, part: string) => void): Promise<void> {
    if (this.loadedVoice === voiceId) this.loadedVoice = null;
    return this.load(voiceId, onProgress);
  }

  /** Downloads (first time) and prepares a voice, picking the fastest way to run it. */
  async load(voiceId: string, onProgress?: (loaded: number, total: number, part: string) => void): Promise<void> {
    if (this.loadedVoice === voiceId) return;
    if (this.loading && this.loadingVoice === voiceId) {
      if (onProgress) this.progressCb = onProgress;
      return this.loading;
    }
    this.progressCb = onProgress ?? null;
    this.parts.clear();
    this.loadingVoice = voiceId;
    this.loading = this.doLoad(voiceId).finally(() => {
      this.loading = null;
      this.loadingVoice = null;
      this.progressCb = null;
    });
    return this.loading;
  }

  private async doLoad(voiceId: string) {
    const v = await findVoice(voiceId);
    if (!v) throw new Error('This voice is no longer available');
    this.clearQueue();
    if (v.family === 'piper') {
      await this.call('piper', { type: 'load', voiceId: v.id, voicesBase: voicesBase() }, 120_000);
      this.voice = v;
      this.loadedVoice = voiceId;
      this.backend = null;
      return;
    }
    if (nativeKokoro) return this.downloadNative(v);
    // Natural voices: try the preferred way of running them; if it is not
    // fast enough, measure the alternative and keep the faster one.
    const order = await backendOrder();
    let best: { backend: Backend; rtf: number; threads: number } | null = null;
    let current: Backend | null = null;
    let lastErr: Error | null = null;
    for (const b of order) {
      try {
        const r = await this.call<{ backend: Backend; rtf: number; threads: number }>('kokoro', this.kokoroLoad(v, b), 120_000);
        current = b;
        if (!best || r.rtf < best.rtf) best = r;
        // Both ways share the same model file, so measuring the second one
        // costs no download: keep going unless this one is clearly fast.
        if (r.rtf <= 0.35) break;
      } catch (e) {
        lastErr = e as Error;
        this.killWorker('kokoro', lastErr);
        current = null;
      }
    }
    if (!best) throw lastErr ?? new Error('The voice could not start');
    if (current !== best.backend) {
      await this.call('kokoro', this.kokoroLoad(v, best.backend), 120_000);
    }
    store.set(PREF_KEY, best.backend);
    // Free the space used by the older compressed model, if present.
    caches.open(VOICE_CACHE).then((c) => c.delete(kokoroCpuUrl())).catch(() => {});
    this.backend = best.backend;
    this.rtf = best.rtf;
    this.threads = best.threads;
    this.voice = v;
    this.loadedVoice = voiceId;
  }

  /**
   * Android app: the natural voices run in the native preparation service,
   * so "loading" one here only means making sure its files are downloaded.
   */
  private async downloadNative(v: BuiltinVoice) {
    const voice = v.style ?? kokoroStyleName(v.id);
    const ready = await Prep.voiceReady({ voice });
    if (!ready.model || !ready.voice) {
      const sub = await Prep.addListener('downloadProgress', (p) => {
        // The small voice file comes first; show the big model's progress.
        if (p.part === 'model' || ready.model) this.progressCb?.(p.loaded, p.total > 0 ? p.total : p.loaded, p.part);
      });
      try {
        await Prep.downloadVoice({ modelUrl: nativeModelUrl(), voiceUrl: kokoroVoiceUrl(v), voice });
      } finally {
        sub.remove();
      }
    }
    this.voice = v;
    this.loadedVoice = v.id;
    this.backend = null;
    // The browser copy of the model is not needed in the app.
    caches.open(VOICE_CACHE).then((c) => { c.delete(kokoroGpuUrl()); c.delete(kokoroCpuUrl()); }).catch(() => {});
  }

  /** Text → phonemes and model input ids (used by the native preparation service). */
  tokenize(text: string, british: boolean): Promise<{ phonemes: string; ids: number[] }> {
    return this.call('kokoro', { type: 'tokenize', text, british }, 30_000);
  }

  /** Synthesise a sentence. Urgent requests (needed right now) go first. */
  synth(text: string, urgent = false): Promise<SynthResult> {
    return new Promise((resolve, reject) => {
      const job = { text, resolve, reject };
      if (urgent) this.queue.unshift(job);
      else this.queue.push(job);
      this.pump();
    });
  }

  /** Drop sentences that were queued but not started (e.g. after skipping). */
  clearQueue() {
    const q = this.queue;
    this.queue = [];
    q.forEach((j) => j.reject(new Error('cancelled')));
  }

  private pump() {
    if (this.busy || this.queue.length === 0) return;
    const v = this.voice;
    if (!v || !this.loadedVoice) {
      this.clearQueue();
      return;
    }
    const job = this.queue.shift()!;
    this.busy = true;
    const voice = v.family === 'kokoro' ? kokoroVoiceUrl(v) : undefined;
    // Allow generously for the measured speed; a sentence taking far longer
    // than that means the engine is stuck.
    const expected = (this.rtf ?? 1) * (job.text.length / 14) * 1000;
    const idleMs = Math.max(25_000, 10_000 + 3 * expected);
    let hang = false;
    try { hang = localStorage.getItem('readaloud.debugHang') === '1' && (localStorage.setItem('readaloud.debugHang', '0'), true); } catch { /* ignore */ }
    if (v.family === 'kokoro' && nativeKokoro) {
      this.busy = false;
      job.reject(new Error('Natural voices are prepared by the app in the background'));
      return;
    }
    this.call<SynthResult>(v.family, { type: 'synth', text: job.text, voice, hang }, idleMs)
      .then(job.resolve, (e: Error) => {
        // A sentence that never finishes means this way of running the voice
        // does not work here: avoid it next time.
        if (e.message === 'timeout' && v.family === 'kokoro' && this.backend) {
          store.set(BAD_KEY, this.backend);
          store.set(PREF_KEY, null);
        }
        job.reject(e);
      })
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }

  reset() {
    this.clearQueue();
    this.workers.forEach((w) => w.terminate());
    this.workers.clear();
    this.pending.forEach((c) => c.reject(new Error('cancelled')));
    this.pending.clear();
    this.busy = false;
    this.loadedVoice = null;
    this.voice = null;
    this.loading = null;
  }
}

export const engine = new VoiceEngine();

export function pcmToWav(pcm: Float32Array, sampleRate: number): Blob {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  let o = 44;
  for (let i = 0; i < pcm.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

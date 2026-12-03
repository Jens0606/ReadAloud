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
import { KokoroNative, useNativeKokoro, f32ToBase64, pcm16Base64ToF32 } from './kokoro-native';
import { isBritishVoice, KOKORO_SAMPLE_RATE, kokoroStyle, kokoroWordTimes } from './kokoro-common';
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
    const model = useNativeKokoro ? (await KokoroNative.status().catch(() => ({ modelReady: false }))).modelReady : await cached(kokoroGpuUrl());
    return model && (await cached(kokoroVoiceUrl(v)));
  }
  return cached(voicesBase() + id + '.onnx');
}

/** Bytes still to download before this voice can be used. */
export async function downloadSize(v: BuiltinVoice): Promise<number> {
  if (await isInstalled(v.id)) return 0;
  if (v.family === 'kokoro') {
    const model = useNativeKokoro ? (await KokoroNative.status().catch(() => ({ modelReady: false }))).modelReady : await cached(kokoroGpuUrl());
    return v.bytes + (model ? 0 : KOKORO_BYTES);
  }
  const engineReady = (await cached(ttsBase() + 'piper_phonemize.data')) && (await cached(ttsBase() + 'ort-wasm-simd-threaded.wasm'));
  return v.bytes + (engineReady ? 0 : ENGINE_BYTES);
}

export async function removeVoice(id: string) {
  const v = await findVoice(id);
  const c = await caches.open(VOICE_CACHE);
  if (v?.family === 'kokoro') {
    await c.delete(kokoroVoiceUrl(v));
    // Remove the shared model when no natural voice is left.
    const others = (await listBuiltinVoices()).filter((x) => x.family === 'kokoro' && x.id !== id);
    let any = false;
    for (const o of others) if (await cached(kokoroVoiceUrl(o))) any = true;
    if (!any) {
      await c.delete(kokoroCpuUrl());
      await c.delete(kokoroGpuUrl());
      if (useNativeKokoro) await KokoroNative.deleteModel().catch(() => {});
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
  /** 'webgpu' (graphics chip), 'wasm' (processor in the browser) or 'native' (app). */
  backend: Backend | 'native' | null = null;
  private nativeStyle: Float32Array | null = null;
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
    if (useNativeKokoro) return this.loadNative(v);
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

  /** Android app: run the natural voice natively on all cores. */
  private async loadNative(v: BuiltinVoice) {
    const st = await KokoroNative.status();
    if (!st.modelReady) {
      const sub = await KokoroNative.addListener('progress', (p) => this.progressCb?.(p.loaded, p.total, 'model'));
      try {
        await KokoroNative.download({ url: kokoroGpuUrl() });
      } finally {
        sub.remove();
      }
    }
    // The voice's style file is small; keep it with the other voice files.
    const res = await cachedResponse(kokoroVoiceUrl(v), (l, t) => this.progressCb?.(l, t, 'voice'));
    this.nativeStyle = new Float32Array(await res.arrayBuffer());
    this.progressCb?.(1, 1, 'starting');
    const { threads } = await KokoroNative.load();
    this.voice = v;
    this.loadedVoice = v.id;
    this.backend = 'native';
    this.threads = threads;
    await this.nativeSynth('Ready.');
    const b = await this.nativeSynth('Interest rates moved sharply during the quarter, and treasurers reviewed their plans.');
    this.rtf = b.ms / 1000 / (b.pcm.length / b.sampleRate);
    // The browser copy of the model is no longer needed in the app.
    caches.open(VOICE_CACHE).then((c) => { c.delete(kokoroGpuUrl()); c.delete(kokoroCpuUrl()); }).catch(() => {});
  }

  /** Text → phoneme ids (in the worker) → audio (native). */
  private async nativeSynth(text: string): Promise<SynthResult> {
    const v = this.voice!;
    const t0 = performance.now();
    const tok = await this.call<{ phonemes: string; ids: number[] }>('kokoro', { type: 'tokenize', text, british: isBritishVoice(kokoroVoiceUrl(v)) }, 30_000);
    const style = kokoroStyle(this.nativeStyle!, tok.ids.length);
    const r = await withTimeout(KokoroNative.synth({ ids: tok.ids, style: f32ToBase64(style), speed: 1 }), 90_000);
    const pcm = pcm16Base64ToF32(r.pcm);
    return { pcm, sampleRate: KOKORO_SAMPLE_RATE, ...kokoroWordTimes(tok.phonemes, r.durations ?? null), ms: performance.now() - t0 };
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
    const run = v.family === 'kokoro' && this.backend === 'native'
      ? this.nativeSynth(job.text)
      : this.call<SynthResult>(v.family, { type: 'synth', text: job.text, voice, hang }, idleMs);
    run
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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** Fetch through the voice cache, with download progress. */
async function cachedResponse(url: string, onProgress?: (l: number, t: number) => void): Promise<Response> {
  const cache = await caches.open(VOICE_CACHE);
  const hit = await cache.match(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  const buf = new Uint8Array(await res.arrayBuffer());
  onProgress?.(buf.length, total || buf.length);
  await cache.put(url, new Response(buf)).catch(() => {});
  return new Response(buf);
}

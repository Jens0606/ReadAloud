// Main-thread side of the built-in (Piper) voice: voice catalogue, download
// status and a small promise wrapper around the worker.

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
export const voicesBase = () => new URL(BASE + 'voices/', location.href).href;
/** Size of the shared Piper engine files (phonemizer + ONNX runtime), downloaded once. */
export const ENGINE_BYTES = 30_000_000;
/** Size of the shared Kokoro model + runtime, downloaded once. */
export const KOKORO_BYTES = 105_000_000;
/** Full-precision model used on the graphics chip (WebGPU). */
export const KOKORO_GPU_BYTES = 345_000_000;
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
let gpuFailed = false;
const kokoroModelUrl = async () => ((await hasWebGPU()) && !gpuFailed ? kokoroGpuUrl() : kokoroCpuUrl());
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
  if (v.family === 'kokoro') return (await cached(await kokoroModelUrl())) && (await cached(kokoroVoiceUrl(v)));
  return cached(voicesBase() + id + '.onnx');
}

/** Bytes still to download before this voice can be used. */
export async function downloadSize(v: BuiltinVoice): Promise<number> {
  if (await isInstalled(v.id)) return 0;
  if (v.family === 'kokoro') {
    const url = await kokoroModelUrl();
    return v.bytes + ((await cached(url)) ? 0 : url === kokoroGpuUrl() ? KOKORO_GPU_BYTES : KOKORO_BYTES);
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

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

/** Runs the built-in voices in background workers (one per voice family). */
class VoiceEngine {
  private workers = new Map<string, Worker>();
  private pending = new Map<number, Pending>();
  private seq = 0;
  private loading: Promise<void> | null = null;
  private loadingVoice: string | null = null;
  private voice: BuiltinVoice | null = null;
  loadedVoice: string | null = null;
  private progressCb: ((loaded: number, total: number, part: string) => void) | null = null;
  private parts = new Map<string, [number, number]>();

  private worker(family: 'kokoro' | 'piper'): Worker {
    let w = this.workers.get(family);
    if (!w) {
      w = family === 'kokoro'
        ? new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' })
        : new Worker(ttsBase() + 'piper-worker.js');
      w.onmessage = (e) => this.onMessage(e.data);
      w.onerror = (e) => {
        const err = new Error(e.message || 'Voice engine crashed');
        this.pending.forEach((p) => p.reject(err));
        this.pending.clear();
        this.reset();
      };
      this.workers.set(family, w);
    }
    return w;
  }

  /** 'webgpu' (graphics chip) or 'wasm' (processor) for the natural voices. */
  backend: 'webgpu' | 'wasm' | null = null;
  /** seconds of computing per second of speech (lower is faster) */
  rtf: number | null = null;

  private onMessage(m: any) {
    if (m.type === 'backend') {
      this.backend = m.backend;
      this.rtf = m.rtf;
      if (m.backend === 'wasm') gpuFailed = true;
      return;
    }
    if (m.type === 'notice') {
      console.warn('[voice]', m.message);
      return;
    }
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

  private call<T>(family: 'kokoro' | 'piper', msg: Record<string, unknown>): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker(family).postMessage({ ...msg, id });
    });
  }

  private async loadMessage(v: BuiltinVoice): Promise<Record<string, unknown>> {
    return v.family === 'kokoro'
      ? {
          type: 'load',
          model: kokoroCpuUrl(),
          modelGpu: kokoroGpuUrl(),
          backend: (await hasWebGPU()) && !gpuFailed ? 'webgpu' : 'wasm',
          voice: kokoroVoiceUrl(v),
          ortBase: ttsBase(),
        }
      : { type: 'load', voiceId: v.id, voicesBase: voicesBase() };
  }

  /** Downloads (first time) and prepares a voice. */
  async load(voiceId: string, onProgress?: (loaded: number, total: number, part: string) => void): Promise<void> {
    if (this.loadedVoice === voiceId) return;
    if (this.loading && this.loadingVoice === voiceId) {
      if (onProgress) this.progressCb = onProgress;
      return this.loading;
    }
    const v = await findVoice(voiceId);
    if (!v) throw new Error('This voice is no longer available');
    this.progressCb = onProgress ?? null;
    this.parts.clear();
    this.loadingVoice = voiceId;
    this.loading = this.loadMessage(v)
      .then((msg) => this.call<void>(v.family, msg))
      .then(() => { this.loadedVoice = voiceId; this.voice = v; })
      .finally(() => { this.loading = null; this.loadingVoice = null; this.progressCb = null; });
    return this.loading;
  }

  synth(text: string): Promise<SynthResult> {
    const v = this.voice;
    if (!v) return Promise.reject(new Error('Voice not loaded'));
    return this.call<SynthResult>(v.family, { type: 'synth', text, voice: v.family === 'kokoro' ? kokoroVoiceUrl(v) : undefined });
  }

  reset() {
    this.workers.forEach((w) => w.terminate());
    this.workers.clear();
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

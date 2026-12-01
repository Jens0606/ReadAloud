// Main-thread side of the built-in (Piper) voice: voice catalogue, download
// status and a small promise wrapper around the worker.

export interface BuiltinVoice {
  id: string;
  name: string;
  accent: string;
  gender: string;
  bytes: number;
  sampleRate: number;
}

export const VOICE_CACHE = 'readaloud-voices-v1';
const BASE = import.meta.env.BASE_URL;
const ttsBase = () => new URL(BASE + 'tts/', location.href).href;
export const voicesBase = () => new URL(BASE + 'voices/', location.href).href;
/** Size of the shared engine files (phonemizer + ONNX runtime), downloaded once. */
export const ENGINE_BYTES = 30_000_000;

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

export async function isInstalled(id: string): Promise<boolean> {
  try {
    const c = await caches.open(VOICE_CACHE);
    return !!(await c.match(voicesBase() + id + '.onnx'));
  } catch {
    return false;
  }
}

export async function engineInstalled(): Promise<boolean> {
  try {
    const c = await caches.open(VOICE_CACHE);
    return !!(await c.match(ttsBase() + 'piper_phonemize.data')) && !!(await c.match(ttsBase() + 'ort-wasm-simd-threaded.wasm'));
  } catch {
    return false;
  }
}

export async function removeVoice(id: string) {
  const c = await caches.open(VOICE_CACHE);
  await c.delete(voicesBase() + id + '.onnx');
  await c.delete(voicesBase() + id + '.onnx.json');
  if (engine.loadedVoice === id) engine.reset();
}

export interface SynthResult {
  pcm: Float32Array;
  sampleRate: number;
  /** phoneme count per spoken word, from the phonemizer */
  words: number[];
  ms: number;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

class PiperEngine {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private loading: Promise<void> | null = null;
  private loadingVoice: string | null = null;
  loadedVoice: string | null = null;
  private progressCb: ((loaded: number, total: number, part: string) => void) | null = null;
  private parts = new Map<string, [number, number]>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(ttsBase() + 'piper-worker.js');
      this.worker.onmessage = (e) => this.onMessage(e.data);
      this.worker.onerror = (e) => {
        const err = new Error(e.message || 'Voice engine crashed');
        this.pending.forEach((p) => p.reject(err));
        this.pending.clear();
        this.reset();
      };
    }
    return this.worker;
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

  private call<T>(msg: Record<string, unknown>): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ensureWorker().postMessage({ ...msg, id });
    });
  }

  /** Downloads (first time) and prepares a voice. */
  load(voiceId: string, onProgress?: (loaded: number, total: number, part: string) => void): Promise<void> {
    if (this.loadedVoice === voiceId) return Promise.resolve();
    if (this.loading && this.loadingVoice === voiceId) {
      if (onProgress) this.progressCb = onProgress;
      return this.loading;
    }
    this.progressCb = onProgress ?? null;
    this.parts.clear();
    this.loadingVoice = voiceId;
    this.loading = this.call<void>({ type: 'load', voiceId, voicesBase: voicesBase() })
      .then(() => { this.loadedVoice = voiceId; })
      .finally(() => { this.loading = null; this.loadingVoice = null; this.progressCb = null; });
    return this.loading;
  }

  synth(text: string): Promise<SynthResult> {
    return this.call<SynthResult>({ type: 'synth', text });
  }

  reset() {
    this.worker?.terminate();
    this.worker = null;
    this.loadedVoice = null;
    this.loading = null;
  }
}

export const engine = new PiperEngine();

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

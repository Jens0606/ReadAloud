// Bridge to the native Kokoro engine in the Android app (KokoroNativePlugin.java).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isApp } from '../platform';

interface KokoroNativePlugin {
  status(): Promise<{ modelReady: boolean; bytes: number; loaded: boolean; cores: number }>;
  download(o: { url: string }): Promise<{ bytes: number }>;
  load(): Promise<{ threads: number }>;
  synth(o: { ids: number[]; style: string; speed: number }): Promise<{ pcm: string; samples: number; durations?: number[]; ms: number }>;
  deleteModel(): Promise<void>;
  addListener(event: 'progress', fn: (p: { loaded: number; total: number }) => void): Promise<PluginListenerHandle>;
}

export const KokoroNative = registerPlugin<KokoroNativePlugin>('KokoroNative');

/** In the Android app the natural voices run natively (all cores). */
export const useNativeKokoro = isApp;

export function f32ToBase64(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** 16-bit little-endian PCM (base64) → floats. */
export function pcm16Base64ToF32(b64: string): Float32Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}

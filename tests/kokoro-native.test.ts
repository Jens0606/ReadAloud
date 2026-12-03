import { describe, expect, it, vi } from 'vitest';
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}), Capacitor: { isNativePlatform: () => false } }));
import { f32ToBase64, pcm16Base64ToF32 } from '../src/tts/kokoro-native';
import { kokoroStyle, kokoroTokenize, kokoroWordTimes } from '../src/tts/kokoro-common';

describe('native bridge encoding', () => {
  it('round-trips float style vectors through base64', () => {
    const a = Float32Array.from([0.5, -1.25, 3e-3, 42]);
    const bytes = Uint8Array.from(atob(f32ToBase64(a)), (c) => c.charCodeAt(0));
    expect(Array.from(new Float32Array(bytes.buffer))).toEqual(Array.from(a));
  });
  it('decodes 16-bit PCM', () => {
    const pcm = new Int16Array([0, 16384, -32768, 32767]);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(pcm.buffer)));
    const f = pcm16Base64ToF32(b64);
    expect(f[0]).toBe(0);
    expect(f[1]).toBeCloseTo(0.5);
    expect(f[2]).toBe(-1);
    expect(f[3]).toBeCloseTo(1, 3);
  });
});

describe('kokoro common', () => {
  it('pads ids and picks the style row by length', () => {
    const ids = kokoroTokenize('hə');
    expect(ids[0]).toBe(0);
    expect(ids.at(-1)).toBe(0);
    const voice = new Float32Array(510 * 256).map((_, i) => Math.floor(i / 256));
    expect(kokoroStyle(voice, ids.length)[0]).toBe(ids.length - 2);
  });
  it('turns durations into word times', () => {
    const r = kokoroWordTimes('ab cd.', [40, 10, 10, 20, 10, 10, 10, 40]);
    expect(r.words).toEqual([2, 2]);
    expect(r.wordTimes![0][0]).toBeCloseTo(1);
    expect(r.wordTimes![1][0]).toBeGreaterThan(r.wordTimes![0][1] - 1e-9);
  });
});

// Shared by the in-browser Kokoro worker and the native (Android) path.
import { VOCAB } from './kokoro-vocab';

export const KOKORO_SAMPLE_RATE = 24000;
export const KOKORO_STYLE_DIM = 256;
const FRAME_RATE = 40; // duration units per second (timestamped model)

/** Phoneme string → model input ids (padded with 0 at both ends). */
export function kokoroTokenize(phonemes: string): number[] {
  const ids = [0];
  for (const ch of phonemes) {
    const id = VOCAB[ch];
    if (id !== undefined) ids.push(id);
    if (ids.length >= 511) break;
  }
  ids.push(0);
  return ids;
}

/** The voice style vector for an input of this many ids. */
export function kokoroStyle(voice: Float32Array, idCount: number): Float32Array {
  const n = Math.min(Math.max(idCount - 2, 0), 509);
  return voice.slice(n * KOKORO_STYLE_DIM, (n + 1) * KOKORO_STYLE_DIM);
}

/**
 * Per-word phoneme counts, and exact [start, end] seconds per word when the
 * model reported per-token durations.
 */
export function kokoroWordTimes(phonemes: string, durs: number[] | null) {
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
  return { words, wordTimes: durs ? wordTimes : undefined };
}

export const isBritishVoice = (voiceUrl: string) => /\/b[fm]_/.test(voiceUrl);

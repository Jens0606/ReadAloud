// Turns a score into sound ahead of time (a second or two of work), so playing it
// afterwards needs no timers: that keeps it steady with the screen off. The
// sound is worked out directly as numbers (no browser audio graph), which is
// quick and also makes it testable.
import type { Score } from './scores';

export const RATE = 22050;
/** Seconds of ringing after the last note; the next piece starts over this. */
export const TAIL = 4;

export const freqOf = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export interface Pcm {
  left: Float32Array;
  right: Float32Array;
}

/** Adds one note into the mix. Each overtone is a recurring sine with its own fade. */
function addNote(out: Pcm, kind: Score['instrument'], t: number, d: number, m: number, v: number, sr: number) {
  const f = freqOf(m);
  const pan = Math.max(-0.45, Math.min(0.45, (m - 60) / 50));
  const gl = Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = Math.sin(((pan + 1) * Math.PI) / 4);
  const start = Math.floor(t * sr);
  const n = out.left.length;
  if (kind === 'pad') {
    const hold = d, rise = 2.2, fall = 2.5;
    const len = Math.min(n - start, Math.floor((hold + fall) * sr));
    const voices: [number, number, number][] = [[f * 0.9977, 0.5, 0], [f * 1.0029, 0.4, 0], [f * 2, 0.09, 0], [f * 0.5, 0.12, 0]];
    for (const [freq, amp] of voices.map((x) => [x[0], x[1]] as const)) {
      const w = (2 * Math.PI * freq) / sr;
      const c = 2 * Math.cos(w);
      let y1 = Math.sin(-w), y2 = Math.sin(-2 * w);
      for (let i = 0; i < len; i++) {
        const y = c * y1 - y2;
        y2 = y1; y1 = y;
        const s = i / sr;
        const env = s < rise ? s / rise : s < hold - 1 ? 1 : Math.max(0, 1 - (s - (hold - 1)) / (fall + 1));
        const x = y * amp * env * v * 0.5;
        out.left[start + i] += x * gl;
        out.right[start + i] += x * gr;
      }
    }
    return;
  }
  // piano: soft overtones that die away faster than the base note; low notes ring longer
  const low = Math.min(1, Math.max(0, (m - 36) / 60));
  const tau = 2.6 - 1.7 * low;
  const peak = v * 0.5;
  const len = Math.min(n - start, Math.floor((d + 1.8) * sr));
  if (len <= 0) return;
  const attack = Math.max(1, Math.floor(0.008 * sr));
  const releaseAt = Math.floor(d * sr);
  const releaseK = Math.exp(-1 / (0.28 * sr));
  const partials: [number, number][] = [[1, 1], [2, 0.42], [3, 0.2], [4, 0.09], [5, 0.04]];
  for (const [mult, amp] of partials) {
    const freq = f * mult * (1 + 0.0004 * mult * mult);
    if (freq > 7000) continue;
    const w = (2 * Math.PI * freq) / sr;
    const c = 2 * Math.cos(w);
    let y1 = Math.sin(-w), y2 = Math.sin(-2 * w);
    // the overtone fades with its own time constant, the whole note settles to a quarter, then is let go
    const k = Math.exp(-1 / ((tau / (mult * 0.8 + 0.4)) * sr));
    const kBody = Math.exp(-1 / (tau * 0.35 * sr));
    let fade = 1, body = 1, rel = 1;
    for (let i = 0; i < len; i++) {
      const y = c * y1 - y2;
      y2 = y1; y1 = y;
      fade *= k;
      body = 0.25 + (body - 0.25) * kBody;
      if (i >= releaseAt) rel *= releaseK;
      const x = y * amp * (0.15 + 0.85 * fade) * body * rel * peak * (i < attack ? i / attack : 1);
      out.left[start + i] += x * gl;
      out.right[start + i] += x * gr;
    }
  }
}

/** A small room: four damped echoes and two smoothers per side (a light "Freeverb"). */
function room(input: Float32Array, side: 0 | 1, sr: number): Float32Array {
  const scale = sr / 44100;
  const spread = side === 0 ? 0 : 23;
  const combs = [1116, 1188, 1277, 1356].map((d) => Math.floor((d + spread) * scale));
  const out = new Float32Array(input.length);
  for (const delay of combs) {
    const buf = new Float32Array(delay);
    let pos = 0, store = 0;
    for (let i = 0; i < input.length; i++) {
      const y = buf[pos];
      store = y * 0.78 + store * 0.22; // damping: the highs fade first
      buf[pos] = input[i] + store * 0.86;
      if (++pos >= delay) pos = 0;
      out[i] += y * 0.25;
    }
  }
  for (const d of [556, 441].map((x) => Math.floor((x + spread) * scale))) {
    const buf = new Float32Array(d);
    let pos = 0;
    for (let i = 0; i < out.length; i++) {
      const b = buf[pos];
      const y = -out[i] + b;
      buf[pos] = out[i] + b * 0.5;
      out[i] = y;
      if (++pos >= d) pos = 0;
    }
  }
  return out;
}

/** The finished sound of a score as numbers: stereo, levelled so it sits quietly under a voice. */
export async function synthScore(score: Score, sr = RATE, yieldEvery = 40): Promise<Pcm> {
  const total = Math.ceil((score.length + TAIL + 0.3) * sr);
  const dry: Pcm = { left: new Float32Array(total), right: new Float32Array(total) };
  let k = 0;
  for (const n of score.notes) {
    addNote(dry, score.instrument, n.t + 0.15, n.d, n.m, n.v, sr);
    if (++k % yieldEvery === 0) await new Promise((r) => setTimeout(r, 0));
  }
  const wet = score.instrument === 'pad' ? 0.35 : 0.3;
  const tone = score.instrument === 'pad' ? 0.28 : 0.45; // softens the highs
  const mix = (d: Float32Array, side: 0 | 1) => {
    const r = room(d, side, sr);
    const o = new Float32Array(total);
    let lp = 0;
    for (let i = 0; i < total; i++) {
      lp += tone * (d[i] * 0.85 + r[i] * wet * 2 - lp);
      o[i] = lp;
    }
    return o;
  };
  const left = mix(dry.left, 0);
  await new Promise((r) => setTimeout(r, 0));
  const right = mix(dry.right, 1);
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  const g = peak > 0 ? 0.7 / peak : 1;
  for (let i = 0; i < total; i++) { left[i] *= g; right[i] *= g; }
  return { left, right };
}

export async function renderScore(score: Score): Promise<AudioBuffer> {
  const pcm = await synthScore(score);
  const buf = new AudioBuffer({ length: pcm.left.length, numberOfChannels: 2, sampleRate: RATE });
  buf.copyToChannel(pcm.left as Float32Array<ArrayBuffer>, 0);
  buf.copyToChannel(pcm.right as Float32Array<ArrayBuffer>, 1);
  return buf;
}

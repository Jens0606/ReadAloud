import { describe, expect, it } from 'vitest';
import { alphaLevel, pianoLevel } from '../src/music/ambient';
import { midi, scoreById, scores } from '../src/music/scores';
import { freqOf } from '../src/music/render';

describe('note names', () => {
  it('turns names into MIDI numbers and frequencies', () => {
    expect(midi('C4')).toBe(60);
    expect(midi('A4')).toBe(69);
    expect(midi('F#3')).toBe(54);
    expect(midi('Bb3')).toBe(58);
    expect(freqOf(69)).toBeCloseTo(440, 5);
    expect(freqOf(57)).toBeCloseTo(220, 5);
    expect(() => midi('H4')).toThrow();
  });
});

describe('the built-in pieces', () => {
  it('has four pieces with unique ids', () => {
    const ids = scores().map((s) => s.id);
    expect(ids).toEqual(['bach-prelude', 'canon', 'gymnopedie', 'calm']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(scoreById('canon')?.composer).toBe('J. Pachelbel');
    expect(scoreById('nope')).toBeUndefined();
  });

  it('every note is sensible: in the piano range, starts inside the piece, never silent or too long', () => {
    for (const s of scores()) {
      expect(s.notes.length).toBeGreaterThan(40);
      expect(s.length).toBeGreaterThan(40);
      expect(s.length).toBeLessThan(200);
      for (const n of s.notes) {
        expect(n.m).toBeGreaterThanOrEqual(28);
        expect(n.m).toBeLessThanOrEqual(96);
        expect(n.t).toBeGreaterThanOrEqual(0);
        expect(n.t).toBeLessThan(s.length);
        expect(n.d).toBeGreaterThan(0);
        expect(n.v).toBeGreaterThan(0);
        expect(n.v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('the Bach prelude is 14 bars of 16 sixteenths and ends in C major', () => {
    const s = scoreById('bach-prelude')!;
    const beat = 60 / 56;
    expect(s.length).toBeCloseTo(14 * 4 * beat, 6);
    const last = s.notes.filter((n) => n.t >= 13 * 4 * beat - 1e-6).map((n) => n.m % 12);
    expect(new Set(last)).toEqual(new Set([0, 4, 7])); // C E G only
  });

  it('the canon keeps to D major', () => {
    const inD = new Set([2, 4, 6, 7, 9, 11, 1]);
    for (const n of scoreById('canon')!.notes) expect(inD.has(n.m % 12)).toBe(true);
  });

  it('the Gymnopédie waltz has a bass note on every bar', () => {
    const s = scoreById('gymnopedie')!;
    const bar = (3 * 60) / 62;
    for (let b = 0; b < 28; b++) {
      expect(s.notes.some((n) => Math.abs(n.t - b * bar) < 1e-6 && n.m < 45)).toBe(true);
    }
  });
});

describe('volume sliders', () => {
  it('are silent at the bottom, rise smoothly, and never get too loud', () => {
    expect(alphaLevel(0)).toBe(0);
    expect(pianoLevel(0)).toBe(0);
    expect(alphaLevel(0.5)).toBeLessThan(alphaLevel(1));
    expect(pianoLevel(0.5)).toBeLessThan(pianoLevel(1));
    expect(alphaLevel(5)).toBe(alphaLevel(1));
    expect(alphaLevel(-1)).toBe(0);
    expect(alphaLevel(1)).toBeLessThanOrEqual(0.35);
  });
});

describe('making the sound of a piece', () => {
  it('every piece makes audible, steady, finite sound that fades out at the end', async () => {
    const { synthScore, RATE, TAIL } = await import('../src/music/render');
    for (const s of scores()) {
      const t0 = Date.now();
      const { left, right } = await synthScore(s, RATE, 1000);
      const took = Date.now() - t0;
      expect(took).toBeLessThan(15000);
      expect(left.length).toBe(right.length);
      expect(left.length).toBeGreaterThan(s.length * RATE);
      let peak = 0, bad = 0;
      for (let i = 0; i < left.length; i++) {
        peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
        if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) bad++;
      }
      expect(bad).toBe(0);
      expect(peak).toBeCloseTo(0.7, 2);
      const rms = (a: Float32Array, from: number, to: number) => {
        let sum = 0;
        for (let i = from; i < to; i++) sum += a[i] * a[i];
        return Math.sqrt(sum / (to - from));
      };
      // sound in the middle of the piece, silence by the very end
      const mid = Math.floor(left.length / 2);
      expect(rms(left, mid, mid + RATE)).toBeGreaterThan(0.01);
      expect(rms(left, left.length - RATE * 0.2, left.length)).toBeLessThan(0.01);
      expect(TAIL).toBeGreaterThanOrEqual(3);
      console.log(s.id, 'made in', took, 'ms');
    }
  }, 120000);
});

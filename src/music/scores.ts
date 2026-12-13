// The classical pieces that are built into the app. They are old, out-of-
// copyright compositions (Bach, Pachelbel, Satie), written out here as notes and
// played by the app's own soft piano, so they work with no internet and no
// downloads. They are simplified: made for calm background listening, not as
// recordings of a performance.

export interface ScoreNote {
  /** start, in seconds */
  t: number;
  /** how long the key is held, in seconds */
  d: number;
  /** MIDI note number (60 = middle C) */
  m: number;
  /** softness / loudness, 0–1 */
  v: number;
}

export interface Score {
  id: string;
  title: string;
  composer: string;
  about: string;
  instrument: 'piano' | 'pad';
  /** seconds from the start to the end of the last note's hold */
  length: number;
  notes: ScoreNote[];
}

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "C4" → 60, "F#3" → 54, "Bb3" → 58 */
export function midi(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`not a note: ${name}`);
  return 12 * (Number(m[3]) + 1) + STEP[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}

const names = (s: string) => s.split(/\s+/).filter(Boolean).map(midi);

/** Prelude in C major (Bach): five notes per bar, played as flowing arpeggios. */
function bachPrelude(): Score {
  const bars = [
    'C4 E4 G4 C5 E5', 'C4 D4 A4 D5 F5', 'B3 D4 G4 D5 F5', 'C4 E4 G4 C5 E5',
    'C4 E4 A4 E5 A5', 'C4 D4 F#4 A4 D5', 'B3 D4 G4 D5 G5', 'B3 C4 E4 G4 C5',
    'A3 C4 E4 G4 C5', 'D3 A3 D4 F#4 C5', 'G3 B3 D4 G4 B4', 'G3 C4 E4 G4 C5',
    'G3 B3 D4 F4 B4', 'C3 E3 G3 C4 E4',
  ].map(names);
  const beat = 60 / 56;
  const sixteenth = beat / 4;
  const notes: ScoreNote[] = [];
  bars.forEach((c, b) => {
    const t0 = b * 4 * beat;
    // the low note rings through the whole bar
    notes.push({ t: t0, d: 4 * beat, m: c[0] - 12, v: 0.32 });
    // 1 2 3 4 5 3 4 5, twice
    const order = [0, 1, 2, 3, 4, 2, 3, 4, 0, 1, 2, 3, 4, 2, 3, 4];
    order.forEach((n, i) => {
      if (i === 0) return; // the first one is the ringing low note above
      notes.push({ t: t0 + i * sixteenth, d: 1.6 * beat, m: c[n], v: n === 0 ? 0.3 : i % 8 === 0 ? 0.4 : 0.34 });
    });
  });
  return {
    id: 'bach-prelude', title: 'Prelude in C', composer: 'J. S. Bach',
    about: 'Flowing, steady arpeggios. Works well for concentration.',
    instrument: 'piano', length: bars.length * 4 * beat, notes,
  };
}

/** Canon in D (Pachelbel): the eight-chord pattern, with the famous tune coming in layer by layer. */
function canon(): Score {
  const beat = 60 / 50;
  const chord = 2 * beat;
  const chords = [
    { bass: 'D2', tones: 'D4 F#4 A4 D5' }, { bass: 'A2', tones: 'C#4 E4 A4 C#5' },
    { bass: 'B2', tones: 'D4 F#4 B4 D5' }, { bass: 'F#2', tones: 'C#4 F#4 A4 C#5' },
    { bass: 'G2', tones: 'B3 D4 G4 B4' }, { bass: 'D2', tones: 'D4 F#4 A4 D5' },
    { bass: 'G2', tones: 'B3 D4 G4 B4' }, { bass: 'A2', tones: 'C#4 E4 A4 C#5' },
  ].map((c) => ({ bass: midi(c.bass), tones: names(c.tones) }));
  const theme = names('F#5 E5 D5 C#5 B4 A4 B4 C#5');
  const walk = names('F#5 E5 E5 D5 D5 C#5 C#5 B4 B4 A4 A4 B4 B4 C#5 C#5 D5');
  const notes: ScoreNote[] = [];
  const cycles = 6;
  for (let cy = 0; cy < cycles; cy++) {
    chords.forEach((c, i) => {
      const t0 = (cy * 8 + i) * chord;
      notes.push({ t: t0, d: chord, m: c.bass, v: 0.4 });
      notes.push({ t: t0, d: chord, m: c.bass + 12, v: 0.18 });
      // gentle broken chord, one note every half beat
      if (cy >= 1) {
        for (let k = 0; k < 4; k++) notes.push({ t: t0 + k * beat * 0.5, d: beat * 1.4, m: c.tones[[1, 2, 3, 2][k]], v: 0.17 });
      } else {
        notes.push({ t: t0 + beat, d: beat * 1.5, m: c.tones[1], v: 0.16 });
      }
      if (cy === 1 || cy === 5) notes.push({ t: t0, d: chord, m: theme[i], v: 0.36 });
      if (cy === 2) for (let k = 0; k < 2; k++) notes.push({ t: t0 + k * beat, d: beat, m: walk[i * 2 + k], v: 0.34 });
      if (cy === 3) for (let k = 0; k < 4; k++) notes.push({ t: t0 + k * beat * 0.5, d: beat * 0.7, m: [theme[i], c.tones[3], c.tones[2], c.tones[3]][k], v: 0.3 });
      if (cy === 4) { notes.push({ t: t0, d: chord, m: theme[i], v: 0.36 }); notes.push({ t: t0, d: chord, m: theme[i] + 12, v: 0.2 }); }
    });
  }
  return {
    id: 'canon', title: 'Canon in D', composer: 'J. Pachelbel',
    about: 'The well-known slow chord pattern and tune, simplified.',
    instrument: 'piano', length: cycles * 8 * chord, notes,
  };
}

/** Gymnopédie No. 1 (Satie): a slow waltz, bass note then two soft chords. */
function gymnopedie(): Score {
  const beat = 60 / 62;
  const bar = 3 * beat;
  const G = { bass: midi('G2'), chord: names('B3 D4 F#4') };
  const D = { bass: midi('D2'), chord: names('A3 C#4 F#4') };
  // melody: [bar, beat, length in beats, note]
  const tune: [number, number, number, string][] = [
    [0, 0, 3, 'F#5'], [1, 0, 1, 'A5'], [1, 1, 1, 'G5'], [1, 2, 1, 'F#5'],
    [2, 0, 1, 'C#5'], [2, 1, 1, 'B4'], [2, 2, 1, 'C#5'], [3, 0, 3, 'D5'],
    [4, 0, 2, 'A4'], [4, 2, 1, 'B4'], [5, 0, 1, 'C#5'], [5, 1, 1, 'D5'], [5, 2, 1, 'E5'],
    [6, 0, 2, 'B4'], [6, 2, 1, 'C#5'], [7, 0, 3, 'A4'],
  ];
  const total = 4 + 8 * 3; // four bars of introduction, then the tune three times
  const notes: ScoreNote[] = [];
  for (let b = 0; b < total; b++) {
    const c = b % 2 === 0 ? G : D;
    const t0 = b * bar;
    notes.push({ t: t0, d: 2.6 * beat, m: c.bass, v: 0.42 });
    for (const k of [1, 2]) for (const m of c.chord) notes.push({ t: t0 + k * beat, d: 1.4 * beat, m, v: 0.2 });
  }
  for (let r = 0; r < 3; r++) {
    for (const [b, bt, len, n] of tune) {
      const m = midi(n);
      notes.push({ t: (4 + r * 8 + b) * bar + bt * beat, d: len * beat * 1.1, m, v: 0.4 });
      if (r === 2) notes.push({ t: (4 + r * 8 + b) * bar + bt * beat, d: len * beat, m: m - 12, v: 0.14 });
    }
  }
  return {
    id: 'gymnopedie', title: 'Gymnopédie No. 1', composer: 'E. Satie',
    about: 'A slow, quiet waltz. The softest of the pieces.',
    instrument: 'piano', length: total * bar, notes,
  };
}

/** Slow warm chords with no tune at all (written for this app). */
function calmPad(): Score {
  const chords = ['D3 A3 C#4 F#4 E5', 'B2 F#3 A3 D4 C#5', 'G2 D3 F#3 B3 A4', 'A2 E3 G3 C#4 B4'].map(names);
  const each = 9;
  const notes: ScoreNote[] = [];
  const rounds = 4;
  for (let r = 0; r < rounds; r++) {
    chords.forEach((c, i) => c.forEach((m, k) => notes.push({ t: (r * 4 + i) * each + k * 0.35, d: each - 0.5, m, v: 0.34 - k * 0.03 })));
  }
  return {
    id: 'calm', title: 'Calm chords', composer: 'ReadAloud',
    about: 'Slow, warm chords with no tune, for when you want it very plain.',
    instrument: 'pad', length: rounds * 4 * each, notes,
  };
}

let cache: Score[] | null = null;

export function scores(): Score[] {
  return (cache ??= [bachPrelude(), canon(), gymnopedie(), calmPad()]);
}

export function scoreById(id: string): Score | undefined {
  return scores().find((s) => s.id === id);
}

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Simulated Android speech engine (the Capacitor text-to-speech plugin).
const calls: { text: string; queueStrategy?: number; rate?: number; voice?: number; resolve: () => void; reject: (e: Error) => void }[] = [];
let rangeListener: ((i: { start: number; end: number; spokenWord: string }) => void) | null = null;
vi.mock('@capacitor-community/text-to-speech', () => ({
  QueueStrategy: { Flush: 0, Add: 1 },
  TextToSpeech: {
    speak: vi.fn((o: any) => new Promise<void>((resolve, reject) => calls.push({ ...o, resolve, reject }))),
    stop: vi.fn(async () => { calls.length = 0; }),
    getSupportedVoices: vi.fn(async () => ({ voices: [
      { name: 'en-gb-x-gba-local', lang: 'en-GB', localService: true, voiceURI: 'a', default: false },
      { name: 'en-us-x-tpf-network', lang: 'en-US', localService: false, voiceURI: 'b', default: false },
    ] })),
    addListener: vi.fn(async (_n: string, fn: any) => { rangeListener = fn; return { remove: async () => {} }; }),
    openInstall: vi.fn(async () => {}),
  },
}));

import { NativeNarrator } from '../src/tts/native-narrator';
import { buildModel } from '../src/textmodel';
import { Spoken } from '../src/spoken';

const flush = () => new Promise((r) => setTimeout(r, 0));
const model = buildModel({ id: 'x', pages: [{ page: 1, paragraphs: ['One two. Three four.', '* * *', 'Five six. Seven.'] }] });

function setup() {
  const events = { sentences: [] as number[], words: [] as [number, number, number][], states: [] as boolean[], finished: 0, errors: [] as string[] };
  const n = new NativeNarrator(new Spoken(model), {
    onSentence: (i) => events.sentences.push(i),
    onWord: (i, a, b) => events.words.push([i, a, b]),
    onState: (p) => events.states.push(p),
    onFinished: () => events.finished++,
    onError: (m) => events.errors.push(m),
  });
  return { n, events };
}

describe('NativeNarrator', () => {
  beforeEach(() => { calls.length = 0; });

  it('queues three sentences (first flushes, rest are added) and skips non-speech', async () => {
    const { n } = setup();
    n.play();
    await flush(); await flush();
    expect(calls.map((c) => c.text)).toEqual(['One two.', 'Three four.', 'Five six.']); // "* * *" has nothing to say
    expect(calls[0].queueStrategy).toBe(0);
    expect(calls[1].queueStrategy).toBe(1);
  });

  it('advances sentence by sentence and tops up the queue', async () => {
    const { n, events } = setup();
    n.play();
    await flush(); await flush();
    calls[0].resolve();
    await flush(); await flush();
    expect(n.index).toBe(1);
    expect(events.sentences.at(-1)).toBe(1);
    expect(calls.length).toBe(4);
    expect(calls[3].queueStrategy).toBe(1);
  });

  it('reports word ranges for the sentence being spoken', async () => {
    const { n, events } = setup();
    n.play();
    await flush(); await flush();
    rangeListener!({ start: 4, end: 7, spokenWord: 'two' });
    expect(events.words.at(-1)).toEqual([0, 4, 7]);
  });

  it('pause stops the engine and ignores late callbacks; seek restarts there', async () => {
    const { n, events } = setup();
    n.play();
    await flush(); await flush();
    const first = calls[0];
    n.pause();
    first.resolve();
    await flush();
    expect(n.index).toBe(0);
    expect(events.states).toEqual([true, false]);
    n.seek(3);
    n.play();
    await flush(); await flush();
    expect(calls[0].text).toBe(model.sentences[3].text);
  });

  it('finishes at the end of the document', async () => {
    const { n, events } = setup();
    n.seek(model.sentences.length - 1);
    n.play();
    await flush(); await flush();
    calls[0].resolve();
    await flush();
    expect(events.finished).toBe(1);
  });

  it('uses the chosen voice by its index in the engine list', async () => {
    const { n } = setup();
    n.voiceName = 'en-us-x-tpf-network';
    n.play();
    await flush(); await flush();
    expect(calls[0].voice).toBe(1);
  });
});

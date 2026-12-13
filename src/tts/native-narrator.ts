import { TextToSpeech, QueueStrategy } from '@capacitor-community/text-to-speech';
import type { PluginListenerHandle } from '@capacitor/core';
import type { NarratorEvents, NarratorLike } from '../speech';
import type { Spoken } from '../spoken';

export interface NativeVoice {
  name: string;
  lang: string;
  localService: boolean;
  voiceURI: string;
  default: boolean;
}

let voicesP: Promise<NativeVoice[]> | null = null;
/** Voices of the tablet's speech engine, in the plugin's index order. */
export function nativeVoices(refresh = false): Promise<NativeVoice[]> {
  if (!voicesP || refresh) {
    voicesP = (async () => {
      for (let i = 0; i < 10; i++) {
        try {
          const { voices } = await TextToSpeech.getSupportedVoices();
          if (voices.length) return voices as NativeVoice[];
        } catch { /* engine still starting */ }
        await new Promise((r) => setTimeout(r, 300));
      }
      return [];
    })();
  }
  return voicesP;
}

/** Friendlier names for Android voice ids like "en-gb-x-gba-local". */
export function nativeVoiceLabel(v: NativeVoice): string {
  const m = /-x-([a-z0-9]+)-(local|network)$/i.exec(v.name);
  const online = !v.localService || /network$/i.test(v.name);
  const base = m ? `Voice ${m[1].toUpperCase()}` : v.name;
  return base + (online ? ' (online)' : '');
}

/**
 * Narrator for the Android app: uses the tablet's own speech engine
 * directly (instant, on-device). The next sentences are queued in the
 * engine while one is spoken, so there are no gaps between sentences.
 */
export class NativeNarrator implements NarratorLike {
  index = 0;
  playing = false;
  rate = 1;
  /** 0–1, set from the volume slider. */
  volume = 1;
  /** Voice name chosen by the user (null = engine default). */
  voiceName: string | null = null;

  private token = 0;
  /** Sentence indices handed to the engine, in speaking order. */
  private queued: number[] = [];
  private listener: Promise<PluginListenerHandle> | null = null;
  private retried = false;

  constructor(private sp: Spoken, private ev: NarratorEvents) {
    this.listener = TextToSpeech.addListener('onRangeStart', (info) => {
      if (!this.playing || this.queued.length === 0) return;
      const i = this.queued[0];
      if (!this.model.sentences[i]) return;
      // What is spoken can differ from what is written: find the word on the page.
      const [a, b] = this.sp.range(i, info.start, info.end);
      this.ev.onWord(i, a, b);
    });
  }

  private get model() {
    return this.sp.model;
  }

  get count() {
    return this.model.sentences.length;
  }

  play() {
    if (this.count === 0) return;
    if (this.index >= this.count) this.index = 0;
    this.playing = true;
    this.retried = false;
    this.ev.onState(true);
    this.restart();
  }

  pause() {
    this.playing = false;
    this.token++;
    this.queued = [];
    TextToSpeech.stop().catch(() => {});
    this.ev.onState(false);
    this.ev.onSentence(this.index);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(index: number) {
    this.index = Math.max(0, Math.min(this.count - 1, index));
    if (this.playing) this.restart();
    else this.ev.onSentence(this.index);
  }

  next() {
    const n = this.sp.next(this.index);
    if (n >= 0) this.seek(n);
  }

  prev() {
    const p = this.sp.prev(this.index);
    if (p >= 0) this.seek(p);
  }

  setRate(rate: number) {
    this.rate = rate;
    if (this.playing) this.restart();
  }

  refresh() {
    if (this.playing) this.restart();
  }

  setVoice(name: string | null) {
    this.voiceName = name;
    if (this.playing) this.restart();
  }

  destroy() {
    this.playing = false;
    this.token++;
    TextToSpeech.stop().catch(() => {});
    this.listener?.then((l) => l.remove()).catch(() => {});
  }

  /** Flush the engine and start speaking from the current sentence. */
  private async restart() {
    const token = ++this.token;
    this.queued = [];
    // Parts that are left out when reading aloud are stepped over.
    const at = this.sp.from(this.index);
    if (at < 0) {
      TextToSpeech.stop().catch(() => {});
      this.playing = false;
      this.ev.onState(false);
      this.ev.onFinished();
      return;
    }
    this.index = at;
    this.ev.onSentence(this.index);
    this.fill(token, true);
  }

  private async voiceOptions(): Promise<{ voice?: number; lang: string }> {
    const voices = await nativeVoices();
    const i = this.voiceName ? voices.findIndex((v) => v.name === this.voiceName) : -1;
    return i >= 0 ? { voice: i, lang: voices[i].lang } : { lang: 'en-GB' };
  }

  /** Keep up to three sentences queued in the speech engine. */
  private async fill(token: number, flush = false) {
    const opts = await this.voiceOptions();
    while (token === this.token && this.playing && this.queued.length < 3) {
      // Sentences with nothing to say (lone page numbers, parts that are left out) are stepped over.
      const next = this.queued.length ? this.sp.next(this.queued[this.queued.length - 1]) : this.sp.from(this.index);
      if (next < 0) break;
      this.queued.push(next);
      const first = flush;
      flush = false;
      TextToSpeech.speak({
        text: this.sp.text(next),
        lang: opts.lang,
        voice: opts.voice,
        rate: this.rate,
        volume: this.volume,
        queueStrategy: first ? QueueStrategy.Flush : QueueStrategy.Add,
      }).then(
        () => this.done(next, token),
        (e) => this.failed(token, e),
      );
    }
  }

  private done(i: number, token: number) {
    if (token !== this.token || !this.playing) return;
    const at = this.queued.indexOf(i);
    if (at >= 0) this.queued.splice(0, at + 1);
    this.retried = false;
    if (this.queued.length === 0) {
      const next = this.sp.next(i);
      if (next < 0) {
        this.playing = false;
        this.ev.onState(false);
        this.ev.onFinished();
        return;
      }
      this.index = next;
      this.restart();
      return;
    }
    this.index = this.queued[0];
    this.ev.onSentence(this.index);
    this.fill(token);
  }

  private failed(token: number, e: unknown) {
    if (token !== this.token || !this.playing) return;
    if (!this.retried) {
      // The engine may still be starting up: try once more shortly.
      this.retried = true;
      setTimeout(() => { if (token === this.token && this.playing) this.restart(); }, 700);
      return;
    }
    this.playing = false;
    this.token++;
    this.ev.onState(false);
    this.ev.onError(`The tablet's speech engine did not respond (${(e as Error)?.message ?? e}). Check Settings → General management → Text-to-speech.`);
  }
}

export function openVoiceInstall() {
  TextToSpeech.openInstall().catch(() => {});
}

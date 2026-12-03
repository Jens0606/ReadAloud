import { TextToSpeech, QueueStrategy } from '@capacitor-community/text-to-speech';
import type { PluginListenerHandle } from '@capacitor/core';
import type { NarratorEvents, NarratorLike } from '../speech';
import { speakable, type TextModel } from '../textmodel';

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
  /** Voice name chosen by the user (null = engine default). */
  voiceName: string | null = null;

  private token = 0;
  /** Sentence indices handed to the engine, in speaking order. */
  private queued: number[] = [];
  private listener: Promise<PluginListenerHandle> | null = null;
  private retried = false;

  constructor(private model: TextModel, private ev: NarratorEvents) {
    this.listener = TextToSpeech.addListener('onRangeStart', (info) => {
      if (!this.playing || this.queued.length === 0) return;
      const i = this.queued[0];
      const s = this.model.sentences[i];
      if (!s) return;
      const text = speakable(s.text);
      const lead = Math.max(0, s.text.indexOf(text.slice(0, Math.min(8, text.length))));
      this.ev.onWord(i, info.start + lead, info.end + lead);
    });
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
    this.seek(this.index + 1);
  }

  prev() {
    this.seek(this.index - 1);
  }

  setRate(rate: number) {
    this.rate = rate;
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
      let next = this.queued.length ? this.queued[this.queued.length - 1] + 1 : this.index;
      // Skip sentences with nothing to say (e.g. lone page numbers).
      while (next < this.count && !/[\p{L}\p{N}]/u.test(speakable(this.model.sentences[next].text))) next++;
      if (next >= this.count) break;
      this.queued.push(next);
      const first = flush;
      flush = false;
      TextToSpeech.speak({
        text: speakable(this.model.sentences[next].text),
        lang: opts.lang,
        voice: opts.voice,
        rate: this.rate,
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
      if (i >= this.count - 1 || this.nextSpeakable(i) < 0) {
        this.playing = false;
        this.ev.onState(false);
        this.ev.onFinished();
        return;
      }
      this.index = i + 1;
      this.restart();
      return;
    }
    this.index = this.queued[0];
    this.ev.onSentence(this.index);
    this.fill(token);
  }

  private nextSpeakable(i: number): number {
    for (let k = i + 1; k < this.count; k++) if (/[\p{L}\p{N}]/u.test(speakable(this.model.sentences[k].text))) return k;
    return -1;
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

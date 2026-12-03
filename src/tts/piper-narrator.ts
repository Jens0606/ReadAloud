import type { NarratorEvents, NarratorLike } from '../speech';
import { speakable, type TextModel } from '../textmodel';
import { engine, pcmToWav } from './builtin';
import { getClip as getStoredClip, putClip } from '../db';
import { encodeClip } from './encode';
import { wordTimings, type WordSpan } from './wordtiming';

interface Clip {
  url: string;
  duration: number;
  words: WordSpan[];
}

/**
 * Narrator that uses the built-in voices (Kokoro or Piper): each sentence is turned into
 * audio in a background worker (the next few are prepared in advance) and
 * played through a normal <audio> element, so it does not depend on the
 * device's text-to-speech engine at all.
 */
export class PiperNarrator implements NarratorLike {
  index = 0;
  playing = false;
  rate = 1;
  voiceId: string | null = null;

  private audio = new Audio();
  private clips = new Map<number, Promise<Clip | null>>();
  private urls = new Map<number, string>();
  private token = 0;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private raf = 0;
  private resumable = false;
  private lastWord = -1;
  private stalls = 0;

  constructor(private model: TextModel, private ev: NarratorEvents, private docId = '') {
    this.audio.preload = 'auto';
    (this.audio as any).preservesPitch = true;
  }

  get count() {
    return this.model.sentences.length;
  }

  /** The <audio> element, for lock-screen / media controls. */
  get element() {
    return this.audio;
  }

  play() {
    if (this.count === 0 || !this.voiceId) return;
    if (this.index >= this.count) this.index = 0;
    this.playing = true;
    this.ev.onState(true);
    if (this.resumable && this.audio.src) {
      this.audio.playbackRate = this.rate;
      this.audio.play().then(() => this.loopWords(this.token)).catch(() => this.playCurrent());
      return;
    }
    this.playCurrent();
  }

  pause() {
    this.playing = false;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.resumable = !!this.audio.src && !this.audio.ended && this.audio.currentTime > 0;
    this.audio.pause();
    cancelAnimationFrame(this.raf);
    this.ev.onBuffering?.(false);
    this.ev.onState(false);
    this.ev.onSentence(this.index);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(index: number) {
    this.index = Math.max(0, Math.min(this.count - 1, index));
    this.resumable = false;
    this.token++;
    this.audio.pause();
    if (this.playing) this.playCurrent();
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
    this.audio.playbackRate = rate; // pitch is preserved, no re-synthesis needed
  }

  setVoice(id: string | null) {
    if (id === this.voiceId) return;
    this.voiceId = id;
    this.dropClips();
    this.resumable = false;
    if (this.playing) this.playCurrent();
  }

  destroy() {
    this.playing = false;
    this.token++;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    cancelAnimationFrame(this.raf);
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.dropClips();
  }

  private dropClips() {
    engine.clearQueue();
    this.clips.clear();
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.urls.clear();
  }

  private async playCurrent() {
    const token = ++this.token;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    cancelAnimationFrame(this.raf);
    this.resumable = false;
    this.lastWord = -1;
    this.ev.onSentence(this.index);

    const started = performance.now();
    let label = 'Preparing voice…';
    let loadingPct = '';
    const tickBusy = () => {
      const secs = Math.round((performance.now() - started) / 1000);
      this.ev.onBuffering?.(true, loadingPct || (secs >= 3 ? `${label} ${secs} s` : label));
    };
    const slow = setTimeout(() => tickBusy(), 300);
    const ticker = setInterval(tickBusy, 1000);
    let clip: Clip | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        // Prepared audio plays instantly, without starting the voice engine.
        const stored = await this.storedClip(this.index);
        if (stored) { clip = stored; this.clips.set(this.index, Promise.resolve(stored)); break; }
        if (token !== this.token) { clearTimeout(slow); clearInterval(ticker); return; }
        await engine.load(this.voiceId!, (l, t) => {
          loadingPct = t > 0 && l < t ? `Loading voice… ${Math.round((l / t) * 100)}%` : '';
          label = 'Getting the voice ready…';
          tickBusy();
        });
        loadingPct = '';
        label = this.index > 0 ? 'Preparing next sentence…' : 'Preparing voice…';
        clip = await this.getClip(this.index, true);
        break;
      } catch (e) {
        if (token !== this.token) { clearTimeout(slow); clearInterval(ticker); return; }
        const msg = (e as Error).message;
        if (msg === 'cancelled' && attempt < 5) continue; // queue was reset; ask again
        if (attempt === 0) {
          // The voice engine stalled or crashed: restart it once (it will
          // try another way of running the voice) before giving up.
          label = 'Restarting voice…';
          this.dropClips();
          engine.reset();
          continue;
        }
        clearTimeout(slow);
        clearInterval(ticker);
        this.ev.onBuffering?.(false);
        this.playing = false;
        this.ev.onState(false);
        this.ev.onError(`The built-in voice could not continue (${msg}). Try again, or choose a Light voice in ⚙ Settings.`);
        return;
      }
    }
    clearTimeout(slow);
    clearInterval(ticker);
    if (token !== this.token || !this.playing) return;
    this.ev.onBuffering?.(false);
    // Waiting between sentences means synthesis is slower than playback.
    if (performance.now() - started > 400 && this.index > 0) {
      this.stalls++;
      if (this.stalls === 3) this.ev.onSlow?.();
    }
    if (!clip) return this.advance(token);

    this.audio.src = clip.url;
    this.audio.playbackRate = this.rate;
    this.audio.onended = () => {
      if (token === this.token) this.advance(token);
    };
    try {
      await this.audio.play();
    } catch (e) {
      if (token !== this.token) return;
      this.playing = false;
      this.ev.onState(false);
      if ((e as Error).name === 'NotAllowedError') this.ev.onError('Tap play to start reading.');
      else this.ev.onError(`Audio could not play: ${(e as Error).message}`);
      return;
    }
    this.loopWords(token);
    this.prefetch();
  }

  private advance(token: number) {
    if (token !== this.token || !this.playing) return;
    if (this.index >= this.count - 1) {
      this.playing = false;
      this.ev.onState(false);
      this.ev.onFinished();
      return;
    }
    const prevPara = this.model.sentences[this.index].para;
    this.index++;
    const newPara = this.model.sentences[this.index].para !== prevPara;
    if (newPara) this.pauseTimer = setTimeout(() => this.playCurrent(), 300 / this.rate);
    else this.playCurrent();
  }

  /** Prepare the next few sentences while this one plays, and forget old ones. */
  private prefetch() {
    // Prepared strictly in order, a few sentences ahead.
    for (let k = 1; k <= 3; k++) if (this.index + k < this.count) this.getClip(this.index + k).catch(() => {});
    for (const i of [...this.clips.keys()]) {
      if (i < this.index - 1 || i > this.index + 6) {
        this.clips.delete(i);
        const u = this.urls.get(i);
        if (u) URL.revokeObjectURL(u);
        this.urls.delete(i);
      }
    }
  }

  private getClip(i: number, urgent = false): Promise<Clip | null> {
    const have = this.clips.get(i);
    if (have) return have;
    const s = this.model.sentences[i];
    const text = speakable(s.text);
    let p: Promise<Clip | null>;
    if (!text || !/[\p{L}\p{N}]/u.test(text)) p = Promise.resolve(null);
    else {
      const voice = this.voiceId;
      const lead = s.text.indexOf(text.slice(0, Math.min(8, text.length)));
      p = this.storedClip(i).then((stored) => stored ?? engine.synth(text, urgent).then((r) => {
        if (voice !== this.voiceId) return null;
        // Keep a compressed copy so this sentence is instant next time.
        if (this.docId && voice) {
          encodeClip(r.pcm, r.sampleRate)
            .then((blob) => putClip(this.docId, voice, i, {
              blob, duration: r.pcm.length / r.sampleRate, words: r.words, wordTimes: r.wordTimes, textLength: s.text.length,
            }))
            .catch(() => {});
        }
        const url = URL.createObjectURL(pcmToWav(r.pcm, r.sampleRate));
        this.urls.set(i, url);
        const duration = r.pcm.length / r.sampleRate;
        // Kept for diagnostics: how long synthesis took vs. audio length.
        ((window as any).__raSynth ??= []).push({ ms: Math.round(r.ms), audio: Math.round(duration * 1000), exact: !!r.wordTimes });
        return { url, duration, words: wordTimings(text, lead > 0 ? lead : 0, duration, r.words, r.wordTimes) };
      }));
      p.catch(() => this.clips.delete(i));
    }
    this.clips.set(i, p);
    return p;
  }

  /** Audio prepared earlier for this sentence, if any. */
  private async storedClip(i: number): Promise<Clip | null> {
    const voice = this.voiceId;
    if (!this.docId || !voice) return null;
    const s = this.model.sentences[i];
    if (!s) return null;
    let rec;
    try {
      rec = await getStoredClip(this.docId, voice, i);
    } catch {
      return null;
    }
    if (!rec || rec.textLength !== s.text.length || voice !== this.voiceId) return null;
    const text = speakable(s.text);
    const lead = Math.max(0, s.text.indexOf(text.slice(0, Math.min(8, text.length))));
    const old = this.urls.get(i);
    if (old) URL.revokeObjectURL(old);
    const url = URL.createObjectURL(rec.blob);
    this.urls.set(i, url);
    return { url, duration: rec.duration, words: wordTimings(text, lead, rec.duration, rec.words, rec.wordTimes) };
  }

  private loopWords(token: number) {
    cancelAnimationFrame(this.raf);
    const clipP = this.clips.get(this.index);
    if (!clipP) return;
    clipP.then((clip) => {
      if (!clip) return;
      const tick = () => {
        if (token !== this.token || !this.playing) return;
        const t = this.audio.currentTime;
        let k = this.lastWord >= 0 && clip.words[this.lastWord]?.t0 <= t ? this.lastWord : 0;
        while (k < clip.words.length - 1 && clip.words[k].t1 <= t) k++;
        if (k !== this.lastWord && clip.words[k]) {
          this.lastWord = k;
          this.ev.onWord(this.index, clip.words[k].start, clip.words[k].end);
        }
        this.raf = requestAnimationFrame(tick);
      };
      tick();
    });
  }
}

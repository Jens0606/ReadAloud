import type { NarratorEvents, NarratorLike } from '../speech';
import { speakable, type TextModel } from '../textmodel';
import { engine, isNativeVoice, pcmToWav } from './builtin';
import { getClip as getStoredClip, preparedSet, putClip } from '../db';
import { encodeClip } from './encode';
import { nativePrep } from './native-prep';
import { wordTimings, type WordSpan } from './wordtiming';

interface Clip {
  url: string;
  duration: number;
  words: WordSpan[];
}

class Superseded extends Error {}

/**
 * Narrator for ReadAloud's own voices. Each sentence is an audio clip played
 * through a normal <audio> element. Clips come from, in order:
 *  1. audio prepared earlier and stored on the device (instant),
 *  2. in the Android app with a natural voice: the native preparation
 *     service, which is told where the reader is and prepares from there,
 *  3. otherwise: the voice engine in a background worker of the page.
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
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private raf = 0;
  private resumable = false;
  private lastWord = -1;
  private stalls = 0;
  /** sentences stored in the page's own database (prepared on the website or by an older app version) */
  private stored: Promise<Set<number>> | null = null;
  private jobReady: Promise<unknown> | null = null;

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

  private get native(): boolean {
    return !!this.docId && isNativeVoice(this.voiceId);
  }

  play() {
    if (this.count === 0 || !this.voiceId) return;
    if (this.index >= this.count) this.index = 0;
    this.playing = true;
    this.ev.onState(true);
    this.startHeartbeat();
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
    this.stopHeartbeat();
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
    this.stored = null;
    this.jobReady = null;
    this.dropClips();
    this.resumable = false;
    if (this.playing) this.playCurrent();
  }

  destroy() {
    this.playing = false;
    this.token++;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.stopHeartbeat();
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

  // ---------- telling the native service where the reader is ----------

  private startHeartbeat() {
    this.stopHeartbeat(false);
    if (!this.native) return;
    this.heartbeat = setInterval(() => {
      if (this.playing && this.native) nativePrep.live(this.docId, this.voiceId!, this.index);
    }, 7000);
  }

  private stopHeartbeat(tell = true) {
    const was = this.heartbeat !== null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (tell && was && this.native) nativePrep.endLive();
  }

  // ---------- playing ----------

  private async playCurrent() {
    const token = ++this.token;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    cancelAnimationFrame(this.raf);
    this.resumable = false;
    this.lastWord = -1;
    this.ev.onSentence(this.index);

    const started = performance.now();
    let label = this.index > 0 ? 'Preparing next sentence…' : 'Preparing voice…';
    let detail = '';
    const tickBusy = () => {
      const secs = Math.round((performance.now() - started) / 1000);
      this.ev.onBuffering?.(true, detail || (secs >= 3 ? `${label} ${secs} s` : label));
    };
    const slow = setTimeout(() => tickBusy(), 300);
    const ticker = setInterval(tickBusy, 1000);
    const stopTimers = () => {
      clearTimeout(slow);
      clearInterval(ticker);
    };
    const note = (l: string, d = '') => {
      label = l;
      detail = d;
    };

    let clip: Clip | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        clip = await this.acquire(this.index, token, note);
        break;
      } catch (e) {
        if (token !== this.token || e instanceof Superseded) return stopTimers();
        const msg = (e as Error).message;
        if (msg === 'cancelled' && attempt < 5) continue; // queue was reset; ask again
        if (attempt === 0 && !this.native) {
          // The voice engine stalled or crashed: restart it once (it will
          // try another way of running the voice) before giving up.
          note('Restarting voice…');
          this.dropClips();
          engine.reset();
          continue;
        }
        stopTimers();
        this.ev.onBuffering?.(false);
        this.playing = false;
        this.stopHeartbeat();
        this.ev.onState(false);
        this.ev.onError(`The voice could not continue (${msg}).`);
        return;
      }
    }
    stopTimers();
    if (token !== this.token || !this.playing) return;
    this.ev.onBuffering?.(false);
    // Waiting between sentences means speech is made slower than it is played.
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
    this.audio.onerror = () => {
      // A stored clip that will not play is skipped rather than stopping the book.
      if (token === this.token && this.playing) this.advance(token);
    };
    try {
      await this.audio.play();
    } catch (e) {
      if (token !== this.token) return;
      if ((e as Error).name === 'NotSupportedError') return this.advance(token);
      this.playing = false;
      this.stopHeartbeat();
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
      this.stopHeartbeat();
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

  /** Get the next few sentences ready while this one plays, and forget old ones. */
  private prefetch() {
    if (this.native) {
      // The service prepares ahead by itself; just have the next clip at hand.
      const n = this.index + 1;
      if (n < this.count && !this.clips.has(n)) {
        const p = this.nativeReady(n).then((c) => {
          if (c === undefined) this.clips.delete(n);
          return c ?? null;
        });
        this.clips.set(n, p);
      }
    } else {
      for (let k = 1; k <= 3; k++) if (this.index + k < this.count) this.webClip(this.index + k, false).catch(() => {});
    }
    for (const i of [...this.clips.keys()]) {
      if (i < this.index - 1 || i > this.index + 6) {
        this.clips.delete(i);
        const u = this.urls.get(i);
        if (u) URL.revokeObjectURL(u);
        this.urls.delete(i);
      }
    }
  }

  // ---------- getting clips ----------

  private speakText(i: number): { text: string; lead: number } | null {
    const s = this.model.sentences[i];
    if (!s) return null;
    const text = speakable(s.text);
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return null;
    return { text, lead: Math.max(0, s.text.indexOf(text.slice(0, Math.min(8, text.length)))) };
  }

  /** The clip for sentence i, waiting for it to be made if necessary. */
  private async acquire(i: number, token: number, note: (label: string, detail?: string) => void): Promise<Clip | null> {
    const sp = this.speakText(i);
    if (!sp) return null;
    const cached = this.clips.get(i);
    if (cached) {
      const c = await cached.catch(() => null);
      if (c) return c;
      this.clips.delete(i);
    }
    const stored = await this.storedClip(i);
    if (stored) {
      this.clips.set(i, Promise.resolve(stored));
      return stored;
    }
    if (token !== this.token) throw new Superseded();
    if (this.native) {
      const c = await this.nativeClip(i, token, note);
      if (c) this.clips.set(i, Promise.resolve(c));
      return c;
    }
    await engine.load(this.voiceId!, (l, t) => note('Getting the voice ready…', t > 0 && l < t ? `Loading voice… ${Math.round((l / t) * 100)}%` : ''));
    note(i > 0 ? 'Preparing next sentence…' : 'Preparing voice…');
    return this.webClip(i, true);
  }

  /** Audio stored in the page's own database, if any. */
  private async storedClip(i: number): Promise<Clip | null> {
    const voice = this.voiceId;
    if (!this.docId || !voice) return null;
    this.stored ??= preparedSet(this.docId, voice).catch(() => new Set<number>());
    if (!(await this.stored).has(i)) return null;
    const s = this.model.sentences[i];
    const sp = this.speakText(i);
    if (!s || !sp) return null;
    let rec;
    try {
      rec = await getStoredClip(this.docId, voice, i);
    } catch {
      return null;
    }
    if (!rec || rec.textLength !== s.text.length || voice !== this.voiceId) return null;
    const old = this.urls.get(i);
    if (old) URL.revokeObjectURL(old);
    const url = URL.createObjectURL(rec.blob);
    this.urls.set(i, url);
    return { url, duration: rec.duration, words: wordTimings(sp.text, sp.lead, rec.duration, rec.words, rec.wordTimes) };
  }

  /** Website (and light voices): make the clip in the page's voice engine, and keep a copy. */
  private webClip(i: number, urgent: boolean): Promise<Clip | null> {
    const have = this.clips.get(i);
    if (have) return have;
    const s = this.model.sentences[i];
    const sp = this.speakText(i);
    let p: Promise<Clip | null>;
    if (!sp) p = Promise.resolve(null);
    else {
      const voice = this.voiceId;
      p = this.storedClip(i).then((stored) => stored ?? engine.synth(sp.text, urgent).then((r) => {
        if (voice !== this.voiceId) return null;
        const duration = r.pcm.length / r.sampleRate;
        if (this.docId && voice) {
          encodeClip(r.pcm, r.sampleRate)
            .then((blob) => putClip(this.docId, voice, i, { blob, duration, words: r.words, wordTimes: r.wordTimes, textLength: s.text.length }))
            .then(() => this.stored?.then((set) => set.add(i)))
            .catch(() => {});
        }
        const url = URL.createObjectURL(pcmToWav(r.pcm, r.sampleRate));
        this.urls.set(i, url);
        // Kept for diagnostics: how long synthesis took vs. audio length.
        const log = ((window as any).__raSynth ??= []) as unknown[];
        log.push({ ms: Math.round(r.ms), audio: Math.round(duration * 1000), exact: !!r.wordTimes });
        if (log.length > 50) log.shift();
        return { url, duration, words: wordTimings(sp.text, sp.lead, duration, r.words, r.wordTimes) };
      }));
      p.catch(() => this.clips.delete(i));
    }
    this.clips.set(i, p);
    return p;
  }

  /** App: a clip the service has already stored (undefined if not ready yet). */
  private async nativeReady(i: number): Promise<Clip | null | undefined> {
    const sp = this.speakText(i);
    if (!sp) return null;
    const r = await nativePrep.clip(this.docId, this.voiceId!, i).catch(() => null);
    if (r === 'skip') return null;
    if (!r) return undefined;
    return { url: r.url, duration: r.duration, words: wordTimings(sp.text, sp.lead, r.duration, r.words, r.wordTimes) };
  }

  /** App: wait for the service to prepare sentence i (it is told to work here first). */
  private async nativeClip(i: number, token: number, note: (label: string, detail?: string) => void): Promise<Clip | null> {
    const voiceId = this.voiceId!;
    // The service needs a job for this document; reading alone creates a
    // paused one, which is prepared only as far as the reader listens.
    this.jobReady ??= nativePrep.ensureJob(this.docId, voiceId, { paused: true, focus: i });
    await this.jobReady.catch((e) => {
      this.jobReady = null;
      throw e;
    });
    const begun = performance.now();
    for (;;) {
      if (token !== this.token || voiceId !== this.voiceId) throw new Superseded();
      const c = await this.nativeReady(i);
      if (c !== undefined) return c;
      nativePrep.live(this.docId, voiceId, i);
      const st = nativePrep.statuses.get(this.docId);
      if (st?.state === 'voice') throw new Error('the voice needs to be downloaded again in ⚙ Settings');
      if (st?.state === 'error') throw new Error(st.message || 'the voice engine reported a problem');
      if (performance.now() - begun > 180_000) throw new Error('the voice did not respond');
      note(i > 0 ? 'Preparing next sentence…' : 'Preparing voice…');
      await nativePrep.nextEvent(700);
    }
  }

  // ---------- word highlighting ----------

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

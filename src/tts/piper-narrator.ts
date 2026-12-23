import type { NarratorEvents, NarratorLike } from '../speech';
import type { Spoken } from '../spoken';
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

  /** 0–1, set from the volume slider. */
  set volume(v: number) {
    this.audio.volume = Math.min(1, Math.max(0, v));
  }

  get volume(): number {
    return this.audio.volume;
  }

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
  /** the version of the spoken text the service was last told about */
  private resynced = -1;

  constructor(private sp: Spoken, private ev: NarratorEvents, private docId = '') {
    this.audio.preload = 'auto';
    (this.audio as any).preservesPitch = true;
  }

  private get model() {
    return this.sp.model;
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
    const n = this.sp.next(this.index);
    if (n >= 0) this.seek(n);
  }

  prev() {
    const p = this.sp.prev(this.index);
    if (p >= 0) this.seek(p);
  }

  setRate(rate: number) {
    this.rate = rate;
    this.audio.playbackRate = rate; // pitch is preserved, no re-synthesis needed
  }

  /** What is spoken changed: audio made for the old wording is not used any more. */
  refresh() {
    this.dropClips();
    this.jobReady = null;
    this.resumable = false;
    if (this.playing) this.playCurrent();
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
    // Parts read on request (a table, a footnote) were only for this reading: the library goes back to what is normally spoken.
    if (this.native && this.jobReady) nativePrep.settle(this.docId, this.voiceId!).catch(() => {});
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
    // Parts that are left out when reading aloud are stepped over.
    const at = this.sp.from(this.index);
    if (at < 0) return this.finished();
    this.index = at;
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
      // Paused (a button, the screen going off) in the instant the clip was starting: not a problem to show.
      if ((e as Error).name === 'AbortError') return;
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
    const next = this.sp.next(this.index);
    if (next < 0) return this.finished();
    const prevPara = this.model.sentences[this.index].para;
    this.index = next;
    const newPara = this.model.sentences[this.index].para !== prevPara;
    if (newPara) this.pauseTimer = setTimeout(() => this.playCurrent(), 300 / this.rate);
    else this.playCurrent();
  }

  private finished() {
    this.playing = false;
    this.stopHeartbeat();
    this.ev.onBuffering?.(false);
    this.ev.onState(false);
    this.ev.onFinished();
  }

  /** Get the next few sentences ready while this one plays, and forget old ones. */
  private prefetch() {
    const keep = new Set<number>([this.index]);
    if (this.native) {
      // The service prepares ahead by itself; just have the next clip at hand.
      const n = this.sp.next(this.index);
      if (n >= 0) {
        keep.add(n);
        if (!this.clips.has(n)) {
          const p = this.nativeReady(n).then((c) => {
            if (c === undefined) this.clips.delete(n);
            return c ?? null;
          });
          this.clips.set(n, p);
        }
      }
    } else {
      let n = this.index;
      for (let k = 1; k <= 3; k++) {
        n = this.sp.next(n);
        if (n < 0) break;
        keep.add(n);
        this.webClip(n, false).catch(() => {});
      }
    }
    for (const i of [...this.clips.keys()]) {
      if (i < this.index - 1 || (i > this.index && !keep.has(i))) {
        this.clips.delete(i);
        const u = this.urls.get(i);
        if (u) URL.revokeObjectURL(u);
        this.urls.delete(i);
      }
    }
  }

  // ---------- getting clips ----------

  /** What the voice says for sentence i (null: nothing). */
  private speakText(i: number): string | null {
    return this.sp.text(i) || null;
  }

  /** When each word is spoken, with the word's place in the sentence as written. */
  private words(i: number, text: string, duration: number, counts: number[], exact?: [number, number][]): WordSpan[] {
    return wordTimings(text, 0, duration, counts, exact).map((w) => {
      const [start, end] = this.sp.range(i, w.start, w.end);
      return { ...w, start, end };
    });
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
    const text = this.speakText(i);
    if (!s || !text) return null;
    let rec;
    try {
      rec = await getStoredClip(this.docId, voice, i);
    } catch {
      return null;
    }
    if (!rec || rec.textLength !== s.text.length || voice !== this.voiceId) return null;
    // Audio made for other wording (before a pronunciation fix, say) is made again.
    if ((rec.sp ?? '') !== this.sp.key(i) || text !== this.speakText(i)) return null;
    const old = this.urls.get(i);
    if (old) URL.revokeObjectURL(old);
    const url = URL.createObjectURL(rec.blob);
    this.urls.set(i, url);
    return { url, duration: rec.duration, words: this.words(i, text, rec.duration, rec.words, rec.wordTimes) };
  }

  /** Website (and light voices): make the clip in the page's voice engine, and keep a copy. */
  private webClip(i: number, urgent: boolean): Promise<Clip | null> {
    const have = this.clips.get(i);
    if (have) return have;
    const s = this.model.sentences[i];
    const text = this.speakText(i);
    let p: Promise<Clip | null>;
    if (!text) p = Promise.resolve(null);
    else {
      const voice = this.voiceId;
      const version = this.sp.version;
      const key = this.sp.key(i);
      p = this.storedClip(i).then((stored) => stored ?? engine.synth(text, urgent).then((r) => {
        // The voice or the wording changed while this was being made: it is not used.
        if (voice !== this.voiceId || version !== this.sp.version) return null;
        const duration = r.pcm.length / r.sampleRate;
        if (this.docId && voice) {
          encodeClip(r.pcm, r.sampleRate)
            .then((blob) => putClip(this.docId, voice, i, { blob, duration, words: r.words, wordTimes: r.wordTimes, textLength: s.text.length, ...(key ? { sp: key } : {}) }))
            .then(() => this.stored?.then((set) => set.add(i)))
            .catch(() => {});
        }
        const url = URL.createObjectURL(pcmToWav(r.pcm, r.sampleRate));
        this.urls.set(i, url);
        // Kept for diagnostics: how long synthesis took vs. audio length.
        const log = ((window as any).__raSynth ??= []) as unknown[];
        log.push({ ms: Math.round(r.ms), audio: Math.round(duration * 1000), exact: !!r.wordTimes });
        if (log.length > 50) log.shift();
        return { url, duration, words: this.words(i, text, duration, r.words, r.wordTimes) };
      }));
      p.catch(() => this.clips.delete(i));
    }
    this.clips.set(i, p);
    return p;
  }

  /** App: a clip the service has already stored (undefined if not ready yet). */
  private async nativeReady(i: number): Promise<Clip | null | undefined> {
    const text = this.speakText(i);
    if (!text) return null;
    const version = this.sp.version;
    const r = await nativePrep.clip(this.docId, this.voiceId!, i).catch(() => null);
    if (!r) return undefined;
    if (r.key !== this.sp.key(i) && this.resynced !== version) {
      // Made for other wording (before a pronunciation fix, say): the service
      // is told what is spoken now, and makes this sentence again.
      this.resynced = version;
      this.jobReady = null;
      return undefined;
    }
    if (!r.clip) return null;
    return { url: r.clip.url, duration: r.clip.duration, words: this.words(i, text, r.clip.duration, r.clip.words, r.clip.wordTimes) };
  }

  /** The service needs a job for this document; reading alone creates a
   *  paused one, which is prepared only as far as the reader listens. */
  private job(focus: number): Promise<unknown> {
    this.jobReady ??= nativePrep.ensureJob(this.docId, this.voiceId!, { paused: true, focus, spoken: this.sp });
    const job = this.jobReady;
    return job.catch((e) => {
      if (this.jobReady === job) this.jobReady = null;
      throw e;
    });
  }

  /** App: wait for the service to prepare sentence i (it is told to work here first). */
  private async nativeClip(i: number, token: number, note: (label: string, detail?: string) => void): Promise<Clip | null> {
    const voiceId = this.voiceId!;
    const begun = performance.now();
    for (;;) {
      if (token !== this.token || voiceId !== this.voiceId) throw new Superseded();
      await this.job(i);
      const c = await this.nativeReady(i);
      if (c !== undefined) return c;
      nativePrep.live(this.docId, voiceId, i);
      const st = nativePrep.statuses.get(this.docId);
      if (st?.state === 'voice' || st?.state === 'error') {
        // Pressing Play again starts the job afresh instead of failing the same way at once.
        this.jobReady = null;
        if (st.state === 'voice') throw new Error('the voice needs to be downloaded again in ⚙ Settings');
        throw new Error(st.message || 'the voice engine reported a problem');
      }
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

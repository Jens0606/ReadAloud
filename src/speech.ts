import type { Spoken } from './spoken';

// ---------- diagnostics ----------

/** Recent speech events, shown in Settings → "Voice not working?" */
export const speechLog: string[] = [];
export function logSpeech(msg: string) {
  const t = new Date().toLocaleTimeString();
  speechLog.push(`${t} ${msg}`);
  if (speechLog.length > 60) speechLog.shift();
}

let lastCancel = 0;

/** Cancels only if something is actually queued; Android's engine can
 *  silently drop the next utterance after an unnecessary cancel(). */
export function safeCancel() {
  try {
    if (speechSynthesis.speaking || speechSynthesis.pending) {
      speechSynthesis.cancel();
      lastCancel = Date.now();
    }
  } catch {
    /* ignore */
  }
}

/** Milliseconds to wait so we never speak right after a cancel(). */
function settleDelay(): number {
  return Math.max(0, 300 - (Date.now() - lastCancel));
}

export type VoiceMode = 'voice' | 'lang' | 'plain';

export function applyVoice(u: SpeechSynthesisUtterance, voice: SpeechSynthesisVoice | null, mode: VoiceMode) {
  if (mode === 'voice' && voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else if (mode !== 'plain' && voice) {
    u.lang = voice.lang;
  }
}

export interface SpeakTestResult {
  ok: boolean;
  started: boolean;
  boundaries: boolean;
  error?: string;
  ms: number;
}

/** Speaks one phrase and reports exactly what happened (used by the speech test). */
export function speakTest(text: string, voice: SpeechSynthesisVoice | null, mode: VoiceMode, rate = 1): Promise<SpeakTestResult> {
  return new Promise((resolve) => {
    safeCancel();
    setTimeout(() => {
      const t0 = Date.now();
      const u = new SpeechSynthesisUtterance(text);
      applyVoice(u, voice, mode);
      u.rate = rate;
      let started = false;
      let boundaries = false;
      let done = false;
      const finish = (ok: boolean, error?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const r = { ok, started, boundaries, error, ms: Date.now() - t0 };
        logSpeech(`test mode=${mode} voice=${voice?.name ?? '-'} → ${ok ? 'OK' : 'FAIL ' + error}${boundaries ? ' (word events)' : ''}`);
        resolve(r);
      };
      u.onstart = () => (started = true);
      u.onboundary = () => (boundaries = true);
      u.onend = () => finish(true);
      u.onerror = (e) => finish(false, e.error);
      const timer = setTimeout(() => finish(false, started ? 'no-end' : 'no-start (engine did not respond)'), 12000);
      (window as any).__raTestUtterance = u; // keep a reference (Chrome GC bug)
      if (speechSynthesis.paused) speechSynthesis.resume();
      speechSynthesis.speak(u);
    }, settleDelay() + 50);
  });
}

// ---------- narrator ----------

/** What the reader needs from any narrator (device voices or built-in voice). */
export interface NarratorLike {
  index: number;
  playing: boolean;
  rate: number;
  readonly count: number;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(index: number): void;
  next(): void;
  prev(): void;
  setRate(rate: number): void;
  /** What is spoken has changed (a rule or a pronunciation fix): say the current sentence afresh. */
  refresh(): void;
  destroy(): void;
}

export interface NarratorEvents {
  /** Current sentence changed (also fires when paused/seeking). */
  onSentence(index: number): void;
  /** A word inside the current sentence is being spoken (offsets within the sentence). */
  onWord(index: number, start: number, end: number): void;
  onState(playing: boolean): void;
  onFinished(): void;
  onError(message: string): void;
  /** The chosen voice failed and a simpler setting is being used instead. */
  onFallback?(mode: VoiceMode): void;
  /** Built-in voice: preparing audio (true) / ready (false). */
  onBuffering?(busy: boolean, message?: string): void;
  /** Built-in voice: speech is being prepared more slowly than it is read. */
  onSlow?(): void;
}

/**
 * Speaks a TextModel sentence by sentence with the Web Speech API.
 * Speaking one sentence at a time gives exact highlighting and reliable
 * resume, and avoids Chrome cutting off long utterances.
 */
export class Narrator implements NarratorLike {
  index = 0;
  playing = false;
  rate = 1;
  /** 0–1, set from the volume slider (applies from the next sentence). */
  volume = 1;
  voice: SpeechSynthesisVoice | null = null;
  /** True once the engine has sent at least one word-boundary event. */
  wordBoundaries = false;
  /** How the voice is applied; degrades automatically if the engine rejects it. */
  mode: VoiceMode = 'voice';

  /** Kept referenced so Chrome does not garbage-collect it mid-sentence. */
  current: SpeechSynthesisUtterance | null = null;
  private token = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;

  constructor(private sp: Spoken, private ev: NarratorEvents) {}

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
    this.failures = 0;
    this.ev.onState(true);
    this.speakCurrent(0);
  }

  pause() {
    this.playing = false;
    this.halt();
    this.ev.onState(false);
    this.ev.onSentence(this.index);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Jump to a sentence; keeps playing if we were playing. */
  seek(index: number) {
    this.index = Math.max(0, Math.min(this.count - 1, index));
    if (this.playing) this.speakCurrent(0);
    else {
      this.halt();
      this.ev.onSentence(this.index);
    }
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
    if (this.playing) this.speakCurrent(0);
  }

  refresh() {
    if (this.playing) this.speakCurrent(0);
  }

  setVoice(v: SpeechSynthesisVoice | null) {
    this.voice = v;
    this.mode = 'voice';
    this.wordBoundaries = false;
    this.failures = 0;
    if (this.playing) this.speakCurrent(0);
  }

  destroy() {
    this.playing = false;
    this.halt();
  }

  private halt() {
    this.token++;
    if (this.timer) clearTimeout(this.timer);
    if (this.watchdog) clearTimeout(this.watchdog);
    this.timer = this.watchdog = null;
    this.current = null;
    safeCancel();
  }

  private speakCurrent(pauseMs: number) {
    this.halt();
    // Parts that are left out when reading aloud are stepped over.
    const at = this.sp.from(this.index);
    if (at < 0) return this.finish();
    this.index = at;
    const token = this.token;
    this.ev.onSentence(this.index);
    this.timer = setTimeout(() => this.utter(token), Math.max(pauseMs, settleDelay()));
  }

  private utter(token: number) {
    if (token !== this.token || !this.playing) return;
    const index = this.index;
    if (!this.model.sentences[index]) return this.finish();
    const text = this.sp.text(index);
    if (!text) return this.advance(token);

    const u = new SpeechSynthesisUtterance(text);
    applyVoice(u, this.voice, this.mode);
    u.rate = this.rate;
    u.volume = this.volume;
    let started = false;
    u.onstart = () => {
      started = true;
      if (token === this.token) this.failures = 0;
    };
    u.onboundary = (e) => {
      if (token !== this.token || e.name === 'sentence') return;
      this.wordBoundaries = true;
      let len = e.charLength;
      if (!len) {
        const m = /^[\p{L}\p{N}'’-]+/u.exec(text.slice(e.charIndex));
        len = m ? m[0].length : 1;
      }
      // What is spoken can differ from what is written: find the word on the page.
      const [a, b] = this.sp.range(index, e.charIndex, e.charIndex + len);
      this.ev.onWord(index, a, b);
    };
    u.onend = () => {
      if (token !== this.token) return;
      this.failures = 0;
      this.advance(token);
    };
    u.onerror = (e) => {
      // Errors for utterances we cancelled ourselves are expected.
      if (token !== this.token) return;
      logSpeech(`error "${e.error}" mode=${this.mode} voice=${this.voice?.name ?? '-'}`);
      this.fail(token, e.error);
    };
    this.current = u;
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);

    // Some engines never start or never finish: retry rather than hang.
    this.watchdog = setTimeout(() => {
      if (token !== this.token) return;
      if (!started && !speechSynthesis.speaking) {
        logSpeech(`no start after 3s mode=${this.mode}`);
        this.fail(token, 'no response');
      }
    }, 3000);
  }

  private fail(token: number, code: string) {
    if (token !== this.token || !this.playing) return;
    this.failures++;
    if (this.failures < 2) {
      this.speakCurrent(0);
      return;
    }
    // Two failures in a row: try a simpler way of choosing the voice.
    const nextMode: VoiceMode | null = this.mode === 'voice' ? 'lang' : this.mode === 'lang' ? 'plain' : null;
    if (nextMode) {
      logSpeech(`falling back to mode=${nextMode}`);
      this.mode = nextMode;
      this.failures = 0;
      this.ev.onFallback?.(nextMode);
      this.speakCurrent(0);
      return;
    }
    this.playing = false;
    this.halt();
    this.ev.onState(false);
    this.ev.onError(
      code === 'not-allowed'
        ? 'Tap play to start reading.'
        : `Your tablet's speech engine is not working (error: ${code}). Open ⚙ Settings → “Voice not working?” for the fix.`,
    );
  }

  private advance(token: number) {
    if (token !== this.token || !this.playing) return;
    const next = this.sp.next(this.index);
    if (next < 0) return this.finish();
    const prevPara = this.model.sentences[this.index].para;
    this.index = next;
    // Small breath between paragraphs, like a narrator.
    const newPara = this.model.sentences[this.index].para !== prevPara;
    this.speakCurrent(newPara ? 350 / this.rate : 0);
  }

  private finish() {
    this.playing = false;
    this.halt();
    this.ev.onState(false);
    this.ev.onFinished();
  }
}

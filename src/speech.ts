import { speakable, type TextModel } from './textmodel';

export interface NarratorEvents {
  /** Current sentence changed (also fires when paused/seeking). */
  onSentence(index: number): void;
  /** A word inside the current sentence is being spoken (offsets within the sentence). */
  onWord(index: number, start: number, end: number): void;
  onState(playing: boolean): void;
  onFinished(): void;
  onError(message: string): void;
}

/**
 * Speaks a TextModel sentence by sentence with the Web Speech API.
 * Speaking one sentence at a time gives us exact highlighting, reliable
 * resume and avoids Chrome cutting off long utterances.
 */
export class Narrator {
  index = 0;
  playing = false;
  rate = 1;
  voice: SpeechSynthesisVoice | null = null;
  /** True once the engine has sent at least one word-boundary event. */
  wordBoundaries = false;

  private token = 0;
  /** Kept referenced so Chrome does not garbage-collect it mid-sentence. */
  current: SpeechSynthesisUtterance | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private errors = 0;

  constructor(private model: TextModel, private ev: NarratorEvents) {}

  get count() {
    return this.model.sentences.length;
  }

  play() {
    if (this.count === 0) return;
    if (this.index >= this.count) this.index = 0;
    this.playing = true;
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
    this.seek(this.index + 1);
  }

  prev() {
    this.seek(this.index - 1);
  }

  setRate(rate: number) {
    this.rate = rate;
    if (this.playing) this.speakCurrent(0);
  }

  setVoice(v: SpeechSynthesisVoice | null) {
    this.voice = v;
    this.wordBoundaries = false;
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
    try {
      speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }

  private speakCurrent(delayMs: number) {
    this.halt();
    const token = this.token;
    this.ev.onSentence(this.index);
    // A short pause after cancel() avoids Chrome dropping the next utterance.
    this.timer = setTimeout(() => this.utter(token), Math.max(60, delayMs));
  }

  private utter(token: number) {
    if (token !== this.token || !this.playing) return;
    const s = this.model.sentences[this.index];
    if (!s) return this.finish();
    const text = speakable(s.text);
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return this.advance(token);

    const u = new SpeechSynthesisUtterance(text);
    // speakable() only trims; map boundary offsets back into the sentence.
    const lead = s.text.indexOf(text.slice(0, Math.min(8, text.length)));
    const shift = lead > 0 ? lead : 0;
    if (this.voice) {
      u.voice = this.voice;
      u.lang = this.voice.lang;
    }
    u.rate = this.rate;
    let started = false;
    u.onstart = () => {
      started = true;
      if (token === this.token) this.errors = 0;
    };
    u.onboundary = (e) => {
      if (token !== this.token || e.name === 'sentence') return;
      this.wordBoundaries = true;
      let len = e.charLength;
      if (!len) {
        const m = /^[\p{L}\p{N}'’-]+/u.exec(text.slice(e.charIndex));
        len = m ? m[0].length : 1;
      }
      this.ev.onWord(this.index, e.charIndex + shift, e.charIndex + shift + len);
    };
    u.onend = () => {
      if (token === this.token) this.advance(token);
    };
    u.onerror = (e) => {
      if (token !== this.token) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      this.errors++;
      if (this.errors >= 3) {
        this.pause();
        this.ev.onError(
          e.error === 'not-allowed'
            ? 'Tap play to start reading.'
            : `The voice stopped working (${e.error}). Try another voice in Settings.`,
        );
      } else this.advance(token);
    };
    this.current = u;
    speechSynthesis.speak(u);

    // Some Android engines occasionally never start; retry once, then skip.
    this.watchdog = setTimeout(() => {
      if (token !== this.token || started || speechSynthesis.speaking) return;
      this.errors++;
      if (this.errors >= 3) {
        this.pause();
        this.ev.onError('The speech engine is not responding. Try another voice in Settings.');
      } else this.speakCurrent(0);
    }, 4000);
  }

  private advance(token: number) {
    if (token !== this.token || !this.playing) return;
    if (this.index >= this.count - 1) return this.finish();
    const prevPara = this.model.sentences[this.index].para;
    this.index++;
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

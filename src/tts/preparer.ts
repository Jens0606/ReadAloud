// Prepares a document's speech in the background with the chosen natural
// voice and stores it, so reading it later starts instantly. Works through
// one document at a time, resumes where it stopped, and lets live reading
// go first (the engine's urgent queue).
import { KeepAwake } from '@capacitor-community/keep-awake';
import { getDoc, getSetting, getText, preparedSet, putClip, setSetting } from '../db';
import { isApp } from '../platform';
import { settings } from '../settings';
import { buildModel, speakable } from '../textmodel';
import { engine, findVoice, isInstalled } from './builtin';
import { encodeClip } from './encode';

export interface PrepStatus {
  docId: string;
  voiceId: string | null;
  /** sentences prepared / to prepare */
  done: number;
  total: number;
  state: 'idle' | 'queued' | 'running' | 'paused' | 'done' | 'needs-voice' | 'error';
  /** estimated seconds left */
  eta: number | null;
  message?: string;
}

const QUEUE_KEY = 'prepQueue';
const PAUSED_KEY = 'prepPaused';

const hasSpeech = (t: string) => /[\p{L}\p{N}]/u.test(speakable(t));

class Preparer extends EventTarget {
  private queue: string[] = [];
  private paused = new Set<string>();
  private running: string | null = null;
  private stopRequested = false;
  private statuses = new Map<string, PrepStatus>();
  private loaded = false;
  private wakeLock: WakeLockSentinel | null = null;
  /** recent speed: milliseconds of work per character */
  private msPerChar: number | null = null;

  async init() {
    if (this.loaded) return;
    this.loaded = true;
    this.queue = await getSetting<string[]>(QUEUE_KEY, []);
    this.paused = new Set(await getSetting<string[]>(PAUSED_KEY, []));
    this.pump();
  }

  private save() {
    setSetting(QUEUE_KEY, this.queue);
    setSetting(PAUSED_KEY, [...this.paused]);
  }

  private emit(s: PrepStatus) {
    this.statuses.set(s.docId, s);
    this.dispatchEvent(new CustomEvent('status', { detail: s }));
  }

  /** Current status (computed from storage if nothing is cached). */
  async status(docId: string): Promise<PrepStatus> {
    const cached = this.statuses.get(docId);
    if (cached) return cached;
    const voiceId = settings().builtinVoice;
    const text = await getText(docId);
    if (!text) return { docId, voiceId, done: 0, total: 0, state: 'idle', eta: null };
    const model = buildModel(text);
    const speakIdx = model.sentences.filter((s) => hasSpeech(s.text)).map((s) => s.index);
    const done = voiceId ? countIn(await preparedSet(docId, voiceId), speakIdx) : 0;
    const state: PrepStatus['state'] = !voiceId || !(await isInstalled(voiceId))
      ? (done > 0 ? 'paused' : 'needs-voice')
      : done >= speakIdx.length ? 'done'
        : this.paused.has(docId) ? 'paused'
          : this.queue.includes(docId) ? 'queued' : 'idle';
    const s = { docId, voiceId, done, total: speakIdx.length, state, eta: null };
    this.statuses.set(docId, s);
    return s;
  }

  /** Add a document to the preparation queue (and start if idle). */
  async start(docId: string) {
    await this.init();
    this.paused.delete(docId);
    if (!this.queue.includes(docId)) this.queue.push(docId);
    this.statuses.delete(docId);
    this.save();
    this.emit(await this.status(docId));
    this.pump();
  }

  pause(docId: string) {
    this.paused.add(docId);
    this.save();
    if (this.running === docId) this.stopRequested = true;
    const s = this.statuses.get(docId);
    if (s) this.emit({ ...s, state: 'paused', eta: null });
  }

  /** Forget a document (deleted, or its text was re-extracted). */
  forget(docId: string) {
    this.queue = this.queue.filter((d) => d !== docId);
    this.paused.delete(docId);
    this.statuses.delete(docId);
    if (this.running === docId) this.stopRequested = true;
    this.save();
  }

  private async pump() {
    if (this.running) return;
    const next = this.queue.find((d) => !this.paused.has(d));
    if (!next) return this.releaseWake();
    this.running = next;
    this.stopRequested = false;
    try {
      await this.prepare(next);
    } catch (e) {
      const s = await this.status(next);
      this.emit({ ...s, state: 'error', eta: null, message: (e as Error).message });
      // Leave it queued but paused so it can be resumed manually.
      this.paused.add(next);
    } finally {
      this.running = null;
      this.save();
    }
    setTimeout(() => this.pump(), 500);
  }

  private async prepare(docId: string) {
    const voiceId = settings().builtinVoice;
    const [meta, text] = await Promise.all([getDoc(docId), getText(docId)]);
    if (!meta || !text) {
      this.forget(docId);
      return;
    }
    if (!voiceId || !(await isInstalled(voiceId)) || !(await findVoice(voiceId))) {
      this.paused.add(docId);
      this.statuses.delete(docId);
      this.emit({ ...(await this.status(docId)), state: 'needs-voice' });
      return;
    }
    const model = buildModel(text);
    const done = await preparedSet(docId, voiceId);
    // Start where the reader is, then wrap round to the beginning.
    const start = Math.min(meta.position, Math.max(0, model.sentences.length - 1));
    const order = [...model.sentences.slice(start), ...model.sentences.slice(0, start)].filter((s) => hasSpeech(s.text));
    const total = order.length;
    let count = order.filter((s) => done.has(s.index)).length;
    const remainingChars = () => order.reduce((n, s) => n + (done.has(s.index) ? 0 : s.text.length), 0);
    const status = (state: PrepStatus['state']): PrepStatus => ({
      docId, voiceId, done: count, total, state,
      eta: this.msPerChar ? (remainingChars() * this.msPerChar) / 1000 : null,
    });

    this.emit(status('running'));
    this.keepAwake();
    await engine.load(voiceId);
    for (const s of order) {
      if (done.has(s.index)) continue;
      if (this.stopRequested || settings().builtinVoice !== voiceId) {
        this.emit(status('paused'));
        return;
      }
      const words = speakable(s.text);
      const t0 = performance.now();
      let r;
      try {
        await engine.load(voiceId);
        r = await engine.synth(words, false);
      } catch (e) {
        if ((e as Error).message === 'cancelled') { await sleep(1000); continue; }
        // The engine was restarted (e.g. stuck): give it a moment and retry once.
        await sleep(2000);
        await engine.load(voiceId);
        r = await engine.synth(words, false);
      }
      const blob = await encodeClip(r.pcm, r.sampleRate);
      await putClip(docId, voiceId, s.index, {
        blob,
        duration: r.pcm.length / r.sampleRate,
        words: r.words,
        wordTimes: r.wordTimes,
        textLength: s.text.length,
      });
      done.add(s.index);
      count++;
      const ms = (performance.now() - t0) / Math.max(1, s.text.length);
      this.msPerChar = this.msPerChar === null ? ms : this.msPerChar * 0.9 + ms * 0.1;
      this.emit(status('running'));
      await sleep(0); // let the page breathe
    }
    this.queue = this.queue.filter((d) => d !== docId);
    this.emit(status('done'));
  }

  private keepAwake() {
    if (isApp) {
      KeepAwake.keepAwake().catch(() => {});
      return;
    }
    if (this.wakeLock || !('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then((w) => {
      this.wakeLock = w;
      w.addEventListener('release', () => (this.wakeLock = null));
    }).catch(() => {});
  }

  private releaseWake() {
    if (isApp) KeepAwake.allowSleep().catch(() => {});
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }
}

function countIn(set: Set<number>, idx: number[]): number {
  let n = 0;
  for (const i of idx) if (set.has(i)) n++;
  return n;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const preparer = new Preparer();

export function formatEta(secs: number | null): string {
  if (secs === null || !isFinite(secs)) return '';
  if (secs < 90) return 'about a minute left';
  const m = Math.round(secs / 60);
  if (m < 60) return `about ${m} min left`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `about ${h} h${rest ? ` ${rest} min` : ''} left`;
}

// Prepares a document's speech in the background with the chosen natural
// voice and stores it, so reading it later starts instantly. Works through
// one document at a time, resumes where it stopped, and lets live reading
// go first (the engine's urgent queue).
import { KeepAwake } from '@capacitor-community/keep-awake';
import { getDoc, getSetting, getText, preparedSet, putClip, setSetting } from '../db';
import { isApp } from '../platform';
import { settings, speechRules } from '../settings';
import { classify, Spoken } from '../spoken';
import { buildModel } from '../textmodel';
import type { DocText } from '../types';
import { engine, findVoice, isInstalled, isNativeVoice } from './builtin';
import { nativePrep } from './native-prep';
import { Prep, type NativeStatus } from './native-plugin';
import { encodeClip } from './encode';

export interface PrepStatus {
  docId: string;
  voiceId: string | null;
  /** sentences prepared / to prepare */
  done: number;
  total: number;
  /** hot / battery / charger: paused by itself, continues automatically */
  state: 'idle' | 'queued' | 'running' | 'paused' | 'done' | 'needs-voice' | 'error' | 'hot' | 'battery' | 'charger';
  /** estimated seconds left */
  eta: number | null;
  message?: string;
  /** what the tablet is doing right now, in words (app only): threads in use and whether it is slowed by warmth */
  detail?: string;
}

const QUEUE_KEY = 'prepQueue';
const PAUSED_KEY = 'prepPaused';

/** What is spoken of a document with the reader's current choices. */
function spokenOf(text: DocText): Spoken {
  const model = buildModel(text);
  return new Spoken(model, classify(text, model), speechRules());
}

class WebPreparer extends EventTarget {
  private queue: string[] = [];
  private paused = new Set<string>();
  private running: string | null = null;
  private stopRequested = false;
  private statuses = new Map<string, PrepStatus>();
  private loaded = false;
  private wakeLock: WakeLockSentinel | null = null;
  /** recent speed: milliseconds of work per character */
  private msPerChar: number | null = null;

  async init(startWorking = true) {
    if (!this.loaded) {
      this.loaded = true;
      this.queue = await getSetting<string[]>(QUEUE_KEY, []);
      this.paused = new Set(await getSetting<string[]>(PAUSED_KEY, []));
    }
    if (startWorking) this.pump();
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
    const spoken = spokenOf(text);
    const speakIdx = spoken.model.sentences.filter((s) => !spoken.silent(s.index)).map((s) => s.index);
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

  /** Moves a document to the front of the queue (and starts it). */
  async first(docId: string) {
    await this.init();
    this.queue = [docId, ...this.queue.filter((d) => d !== docId)];
    return this.start(docId);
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

  /** Jobs waiting in this (web) queue, with whether each is paused. */
  async queued(): Promise<{ docId: string; paused: boolean }[]> {
    await this.init(false);
    return this.queue.map((d) => ({ docId: d, paused: this.paused.has(d) }));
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
    const spoken = spokenOf(text);
    const model = spoken.model;
    const done = await preparedSet(docId, voiceId);
    // Start where the reader is, then wrap round to the beginning.
    const start = Math.min(meta.position, Math.max(0, model.sentences.length - 1));
    const order = [...model.sentences.slice(start), ...model.sentences.slice(0, start)].filter((s) => !spoken.silent(s.index));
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
      const words = spoken.text(s.index);
      const key = spoken.key(s.index);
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
        ...(key ? { sp: key } : {}),
      });
      done.add(s.index);
      count++;
      // A breather between sentences, depending on the chosen effort.
      const rest = settings().effort === 'gentle' ? 1 : settings().effort === 'balanced' ? 0.15 : 0;
      await sleep(Math.min(20_000, (performance.now() - t0) * rest));
      const ms = (performance.now() - t0) / Math.max(1, s.text.length);
      this.msPerChar = this.msPerChar === null ? ms : this.msPerChar * 0.9 + ms * 0.1;
      this.emit(status('running'));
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

export function runningDetail(s: NativeStatus): string {
  const parts: string[] = [];
  // What the user can do something about comes first.
  if (s.powerSave) parts.push('⚠ Power saving is on, which slows preparing. Turn it off in the tablet’s Settings → Battery');
  if (s.charging === false) parts.push('plug in the charger to keep going (preparing stops when the battery is low)');
  // The speed of all engines together: that is what the user waits for.
  const engines = Math.max(1, s.engines ?? 1);
  if (s.rtf > 0) parts.push(`speed ${(engines / s.rtf).toFixed(1)}× (an hour of audio takes about ${Math.round((s.rtf * 60) / engines)} min)`);
  if (s.threads > 0) parts.push(`${s.threads} processor thread${s.threads === 1 ? '' : 's'}`);
  if (s.busy !== undefined && s.busy >= 0) parts.push(`working ${s.busy}% of the time`);
  if (s.effort) parts.push(`${s.effort[0].toUpperCase()}${s.effort.slice(1)} setting`);
  if ((s.thermal ?? 0) >= 2) parts.push('slowed because the tablet is warm');
  return parts.join(' · ');
}

function fromNative(s: NativeStatus): PrepStatus {
  const map: Record<string, PrepStatus['state']> = {
    running: 'running', queued: 'queued', tokens: 'queued', paused: 'paused', voice: 'needs-voice',
    hot: 'hot', battery: 'battery', charger: 'charger', done: 'done', error: 'error',
  };
  return {
    docId: s.doc, voiceId: 'kokoro-' + s.voice, done: s.done, total: s.total,
    state: map[s.state] ?? 'idle', eta: s.eta > 0 ? s.eta : null, message: s.message || undefined,
    detail: s.state === 'running' ? runningDetail(s)
      : s.state === 'tokens' ? 'Waiting for ReadAloud to get the text ready. This part needs the app open for a minute or two; the rest carries on in the background.'
      : undefined,
  };
}

/**
 * What the rest of the app uses. In the Android app, natural voices are
 * prepared by the native background service; everything else (the website,
 * and the light voices) is prepared here in the web layer.
 */
class Preparer extends EventTarget {
  private web = new WebPreparer();
  private ready: Promise<void> | null = null;

  constructor() {
    super();
    const forward = (s: PrepStatus) => this.dispatchEvent(new CustomEvent('status', { detail: s }));
    this.web.addEventListener('status', (e) => forward((e as CustomEvent<PrepStatus>).detail));
    nativePrep.addEventListener('status', (e) => forward(fromNative((e as CustomEvent<NativeStatus>).detail)));
  }

  private get native(): boolean {
    return isNativeVoice(settings().builtinVoice);
  }

  init(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        if (isApp) {
          await nativePrep.init().catch((e) => console.warn('[prep] native service unavailable', e));
          if (this.native) {
            // Coming from an earlier version: the voice's small style file may
            // still be missing on the native side although the model is there.
            const v = await findVoice(settings().builtinVoice);
            if (v?.style) {
              const r = await Prep.voiceReady({ voice: v.style }).catch(() => null);
              if (r && r.model && !r.voice) await engine.load(v.id).catch(() => {});
            }
            // Jobs queued by an earlier version of the app move to the service.
            for (const j of await this.web.queued()) {
              this.web.forget(j.docId);
              await nativePrep.ensureJob(j.docId, settings().builtinVoice!, { paused: j.paused }).catch(() => {});
            }
            return;
          }
        }
        await this.web.init();
      })();
    }
    return this.ready;
  }

  async status(docId: string): Promise<PrepStatus> {
    if (!this.native) return this.web.status(docId);
    await this.init();
    const s = nativePrep.statuses.get(docId);
    if (s) return fromNative(s);
    const voiceId = settings().builtinVoice;
    const ok = !!voiceId && (await isInstalled(voiceId));
    return { docId, voiceId, done: 0, total: 0, state: ok ? 'idle' : 'needs-voice', eta: null };
  }

  async start(docId: string) {
    if (!this.native) return this.web.start(docId);
    await this.init();
    Prep.requestNotifications().catch(() => {});
    try {
      await nativePrep.ensureJob(docId, settings().builtinVoice!, { paused: false });
      // A job paused earlier is resumed when the user asks to prepare.
      await Prep.resumeJob({ doc: docId });
    } catch (e) {
      this.dispatchEvent(new CustomEvent('status', { detail: {
        docId, voiceId: settings().builtinVoice, done: 0, total: 0, state: 'error', eta: null, message: (e as Error).message,
      } satisfies PrepStatus }));
    }
  }

  /** Prepares this document next, ahead of the others waiting. */
  async first(docId: string) {
    if (this.native) {
      await this.start(docId);
      await Prep.prioritizeJob({ doc: docId }).catch(() => {});
      return;
    }
    return this.web.first(docId);
  }

  pause(docId: string) {
    if (this.native) nativePrep.pause(docId);
    else this.web.pause(docId);
  }

  /** Forget a document's preparation and delete its prepared audio (text changed, or document deleted). */
  forget(docId: string): Promise<void> {
    this.web.forget(docId);
    return isApp ? nativePrep.remove(docId, true) : Promise.resolve();
  }

  /** The effort setting changed. */
  applyEffort() {
    if (isApp) nativePrep.applyEffort();
  }
}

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

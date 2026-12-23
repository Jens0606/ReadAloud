// Android app: drives the native preparation service. The service does the
// heavy work (making and storing the audio); this module supplies it with
// the text to speak, as phoneme ids, and relays its progress.
import { Capacitor } from '@capacitor/core';
import { getDoc, getText, preparedSet } from '../db';
import { onSettings, settings, speechRules, updateSettings } from '../settings';
import { classify, Spoken } from '../spoken';
import { buildModel, textFingerprint, type TextModel } from '../textmodel';
import type { DocMeta, DocText } from '../types';
import { sentenceMap } from './remap';

const PENDING = 'ra-remap-';
import { engine, kokoroStyleName } from './builtin';
import { kokoroWordTimes } from './kokoro-common';
import { Prep, type NativeStatus } from './native-plugin';

export interface ReadyClip {
  url: string;
  duration: number;
  words: number[];
  wordTimes?: [number, number][];
}

class NativePrep extends EventTarget {
  private started: Promise<void> | null = null;
  private docs = new Map<string, { meta: DocMeta; model: TextModel; spoken: Spoken }>();
  private pendingNow = new Map<string, { oldTotal: number; oldFingerprint: string; total: number; fingerprint: string; map: string }>();
  private rules = '';
  private feeding = new Map<string, Promise<void>>();
  private focus = new Map<string, number>();
  private urgent = new Set<string>();
  private refeed = new Set<string>();
  readonly statuses = new Map<string, NativeStatus>();
  private waiters = new Set<() => void>();

  /** Connects to the service and continues supplying text for unfinished jobs. */
  init(): Promise<void> {
    if (!this.started) {
      this.started = (async () => {
        await Prep.addListener('prepStatus', (s) => {
          this.statuses.set(s.doc, s);
          this.dispatchEvent(new CustomEvent('status', { detail: s }));
          // The service asks for more text when it has none left to work on.
          if (s.state === 'tokens') this.feed(s.doc, s.voice);
          this.wake();
        });
        await Prep.addListener('clipReady', () => this.wake());
        // What is left out or said differently changed: work it out again for every document.
        this.rules = JSON.stringify(speechRules());
        onSettings(() => {
          const now = JSON.stringify(speechRules());
          if (now === this.rules) return;
          this.rules = now;
          this.docs.clear();
        });
        await this.applyEffort();
        const { jobs } = await Prep.jobs();
        for (const j of jobs) this.statuses.set(j.doc, j);
        // One book at a time, in queue order: feeding several at once only makes each slower.
        (async () => {
          for (const j of jobs) if (j.state !== 'done' && j.state !== 'paused') await this.feed(j.doc, j.voice);
        })().catch(() => {});
      })().catch((e) => {
        this.started = null;
        throw e;
      });
    }
    return this.started;
  }

  applyEffort() {
    // The smaller 8-bit model turned out slower than the full one on the processor (measured on the test
    // machine, as in browsers), so the full model is always used; a 'fast' choice from 1.0.26 is undone.
    if (settings().voiceModel === 'fast') updateSettings({ voiceModel: 'quality' });
    Prep.setModel({ fast: false }).catch(() => {});
    return Prep.setEffort({ effort: settings().effort, onlyCharging: settings().prepOnlyCharging }).catch(() => {});
  }

  private wake() {
    const w = [...this.waiters];
    this.waiters.clear();
    w.forEach((fn) => fn());
  }

  /** Resolves when the service reports something new, or after `ms`. */
  nextEvent(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.waiters.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private async doc(docId: string) {
    let d = this.docs.get(docId);
    if (!d) {
      const [meta, text] = await Promise.all([getDoc(docId), getText(docId)]);
      if (!meta || !text) throw new Error('Document not found');
      const model = buildModel(text);
      d = { meta, model, spoken: new Spoken(model, classify(text, model), speechRules()) };
      if (this.docs.size >= 4) this.docs.delete(this.docs.keys().next().value!);
      this.docs.set(docId, d);
    }
    return d;
  }

  /**
   * The text was read again. Audio already prepared for sentences that say the
   * same is kept (under their new numbers); the rest is made again.
   */
  async remap(docId: string, before: DocText, after: DocText): Promise<number> {
    this.planRemap(docId, before, after);
    return this.applyPending(docId);
  }

  /**
   * Written down BEFORE the new text is saved, so that if the app is closed in between,
   * the renumbering still happens the next time that book is prepared (instead of the audio being thrown away).
   */
  planRemap(docId: string, before: DocText, after: DocText) {
    this.forgetDoc(docId);
    const was = buildModel(before);
    const now = buildModel(after);
    const map = sentenceMap(was.sentences.map((s) => s.text), now.sentences.map((s) => s.text));
    const rec = {
      oldTotal: was.sentences.length,
      oldFingerprint: textFingerprint(was),
      total: now.sentences.length,
      fingerprint: textFingerprint(now),
      map: map.map((v) => (v < 0 ? '' : String(v))).join(','),
    };
    try { localStorage.setItem(PENDING + docId, JSON.stringify(rec)); } catch { /* no storage: the remap below still runs */ }
    this.pendingNow.set(docId, rec);
  }

  /** Does a renumbering that was planned but not finished. Safe to repeat. */
  async applyPending(docId: string): Promise<number> {
    let rec = this.pendingNow.get(docId);
    if (!rec) {
      try { const raw = localStorage.getItem(PENDING + docId); if (raw) rec = JSON.parse(raw); } catch { /* ignore */ }
    }
    if (!rec) return 0;
    try {
      const r = await Prep.remapDoc({ doc: docId, ...rec });
      this.pendingNow.delete(docId);
      try { localStorage.removeItem(PENDING + docId); } catch { /* ignore */ }
      return r.kept;
    } catch (e) {
      console.warn('[prep] could not keep the prepared audio (will try again)', e);
      return 0;
    }
  }

  /**
   * The reader was closed. What it chose to read on request (parts that are normally left out) must not
   * stay part of the book's job, or the book would show as unfinished again.
   */
  async settle(docId: string, voiceId: string): Promise<void> {
    this.docs.delete(docId);
    await this.ensureJob(docId, voiceId, { paused: true });
  }

  /** Drops a plan whose new text was never saved. */
  cancelPending(docId: string) {
    this.pendingNow.delete(docId);
    try { localStorage.removeItem(PENDING + docId); } catch { /* ignore */ }
  }

  /** Text changed (extracted again): forget what we know about it. */
  forgetDoc(docId: string) {
    this.docs.delete(docId);
    this.statuses.delete(docId);
  }

  /**
   * Makes sure the service has a job for this document and voice.
   * `paused` only matters for a new job: a paused job is prepared only as
   * far as the reader listens; an active one is prepared in full.
   */
  async ensureJob(docId: string, voiceId: string, o: { paused: boolean; focus?: number; spoken?: Spoken }): Promise<NativeStatus> {
    await this.init();
    await this.applyPending(docId);
    const d = await this.doc(docId);
    // The open document knows best what is spoken (it may read a part that is normally left out).
    if (o.spoken) d.spoken = o.spoken;
    const { meta, model, spoken } = d;
    const voice = kokoroStyleName(voiceId);
    // Sentences with nothing to say or that are left out, and ones already
    // stored (as they are spoken now) by an earlier version of the app, need no work.
    const skip: number[] = [];
    const old = await preparedSet(docId, voiceId).catch(() => new Set<number>());
    for (const s of model.sentences) if (spoken.silent(s.index) || (old.has(s.index) && spoken.key(s.index) === '')) skip.push(s.index);
    const focus = o.focus ?? meta.position;
    this.focus.set(docId, focus);
    const status = await Prep.startJob({
      doc: docId, voice, title: meta.title, total: model.sentences.length,
      fingerprint: textFingerprint(model), skip, keys: spoken.keys(), paused: o.paused, focus,
    });
    this.statuses.set(docId, status);
    this.dispatchEvent(new CustomEvent('status', { detail: status }));
    this.feed(docId, voice);
    return status;
  }

  /** Turns the document's text into phoneme ids for the service, nearest the reading position first. */
  private feed(docId: string, voice: string): Promise<void> {
    const running = this.feeding.get(docId);
    if (running) {
      this.refeed.add(docId);
      return running;
    }
    const run = (async () => {
      const british = /^b[fm]_/.test(voice);
      for (;;) {
        this.refeed.delete(docId);
        const quick = this.urgent.delete(docId);
        const { indices } = await Prep.tokensNeeded({ doc: docId, voice, from: this.focus.get(docId) ?? 0, max: quick ? 4 : 40 });
        if (indices.length === 0) {
          if (this.refeed.has(docId)) continue;
          break;
        }
        // Looked up each round: what is spoken can change while this runs.
        const { model, spoken } = await this.doc(docId);
        const items: { i: number; ids: number[]; ph: string; k?: string }[] = [];
        let hiccup = false;
        for (const i of indices) {
          if (!model.sentences[i]) continue;
          const text = spoken.text(i);
          const k = spoken.key(i) || undefined;
          if (!text) {
            items.push({ i, ids: [0, 0], ph: '', k }); // nothing to say: the service skips it
            continue;
          }
          try {
            const tok = await engine.tokenize(text, british);
            items.push({ i, ids: tok.ids, ph: tok.phonemes, k });
          } catch (e) {
            // A hiccup (the tokenizer timed out or was reset) must not make the sentence silent for good:
            // what was done is handed over and the rest is tried again in a moment.
            console.warn('[prep] could not tokenize sentence', i, e);
            hiccup = true;
            break;
          }
        }
        if (items.length) await Prep.addTokens({ doc: docId, voice, items });
        if (hiccup) {
          setTimeout(() => { this.feed(docId, voice); }, 5000);
          break;
        }
      }
    })()
      .catch((e) => console.warn('[prep] could not supply text', e))
      .finally(() => this.feeding.delete(docId));
    this.feeding.set(docId, run);
    return run;
  }

  /** The reader is listening at this sentence: the service works there first. */
  live(docId: string, voiceId: string, index: number) {
    const voice = kokoroStyleName(voiceId);
    const moved = Math.abs((this.focus.get(docId) ?? -99) - index) > 1;
    this.focus.set(docId, index);
    Prep.live({ doc: docId, voice, index }).catch(() => {});
    if (moved) {
      this.urgent.add(docId);
      this.feed(docId, voice);
    }
  }

  endLive() {
    Prep.endLive().catch(() => {});
  }

  /**
   * Stored audio for a sentence, with the fingerprint of the wording it was
   * made for; `clip` is null when there is nothing to play. Null: not ready yet.
   */
  async clip(docId: string, voiceId: string, index: number): Promise<{ key: string; clip: ReadyClip | null } | null> {
    const r = await Prep.getClip({ doc: docId, voice: kokoroStyleName(voiceId), index });
    const key = r.key ?? '';
    if (r.state === 'skip') return { key, clip: null };
    if (r.state !== 'ready' || !r.path) return null;
    const durs = r.durations ? r.durations.split(',').map(Number) : null;
    const { words, wordTimes } = kokoroWordTimes(r.phonemes ?? '', durs && durs.length > 2 ? durs : null);
    return {
      key,
      clip: {
        url: Capacitor.convertFileSrc(r.path),
        duration: (r.samples ?? 0) / (r.sampleRate || 24000),
        words,
        wordTimes,
      },
    };
  }

  pause(docId: string) {
    return Prep.pauseJob({ doc: docId }).catch(() => {});
  }

  async remove(docId: string, deleteAudio: boolean) {
    this.forgetDoc(docId);
    await Prep.removeJob({ doc: docId, deleteAudio }).catch(() => {});
  }
}

export const nativePrep = new NativePrep();

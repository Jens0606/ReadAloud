// The native side of the Android app (PrepPlugin.java): prepares speech in a
// background service and stores it as files.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeStatus {
  doc: string;
  voice: string;
  title: string;
  done: number;
  total: number;
  /** running, queued, paused, tokens, voice, hot, battery, charger, done, error */
  state: string;
  eta: number;
  message: string;
  rtf: number;
  threads: number;
  /** Android thermal status: 0 cool, 1 light, 2 moderate (slowed), 3 severe (paused) */
  thermal?: number;
  effort?: string;
  /** percent of the last minute the voice engine was busy (-1: not known) */
  busy?: number;
  /** voice engines working side by side now */
  engines?: number;
  /** the tablet's power saving is on, which holds the processor back */
  powerSave?: boolean;
  charging?: boolean;
}

export interface NativeClip {
  state: 'ready' | 'missing' | 'skip';
  /** fingerprint of the wording the audio was made for ('' = the sentence as written) */
  key?: string;
  path?: string;
  samples?: number;
  sampleRate?: number;
  durations?: string;
  phonemes?: string;
}

export interface PrepPlugin {
  device(): Promise<{ cores: number; thermal: number; charging: boolean; battery: number; sdk: number; powerSave?: boolean; unrestricted?: boolean }>;
  /** Shows the system's question: may ReadAloud run freely in the background? */
  requestUnrestricted(): Promise<void>;
  voiceReady(o: { voice: string }): Promise<{ model: boolean; voice: boolean; fast?: boolean }>;
  /** The smaller, quicker copy of the voice model (true) or the full one. */
  setModel(o: { fast: boolean }): Promise<void>;
  downloadVoice(o: { modelUrl: string; voiceUrl: string; voice: string }): Promise<void>;
  deleteVoiceFiles(o: { voice?: string; model?: boolean }): Promise<void>;
  requestNotifications(): Promise<void>;
  /** `keys`: the sentences that are not spoken as written; audio made for other wording is made again. */
  startJob(o: { doc: string; voice: string; title: string; total: number; fingerprint: string; skip?: number[]; keys?: { i: number; k: string }[]; paused: boolean; focus: number }): Promise<NativeStatus>;
  addTokens(o: { doc: string; voice: string; items: { i: number; ids: number[]; ph: string; k?: string }[] }): Promise<void>;
  tokensNeeded(o: { doc: string; voice: string; from: number; max: number }): Promise<{ indices: number[] }>;
  pauseJob(o: { doc: string }): Promise<void>;
  resumeJob(o: { doc: string }): Promise<void>;
  /** Moves the document's job to the front of the queue. */
  prioritizeJob(o: { doc: string }): Promise<void>;
  /** The text was read again: `map` lists, per new sentence, the old sentence that says the same (empty: none). */
  remapDoc(o: { doc: string; oldTotal: number; oldFingerprint: string; total: number; fingerprint: string; map: string }): Promise<{ kept: number }>;
  removeJob(o: { doc: string; deleteAudio: boolean }): Promise<void>;
  setEffort(o: { effort: string; onlyCharging: boolean }): Promise<void>;
  live(o: { doc: string; voice: string; index: number }): Promise<void>;
  endLive(): Promise<void>;
  getClip(o: { doc: string; voice: string; index: number }): Promise<NativeClip>;
  jobs(): Promise<{ jobs: NativeStatus[] }>;
  /** Bytes of prepared audio per document, of the voice files, and free on the tablet. */
  usage(): Promise<{ docs: Record<string, number>; voices: number; free: number }>;
  addListener(event: 'prepStatus', fn: (s: NativeStatus) => void): Promise<PluginListenerHandle>;
  addListener(event: 'clipReady', fn: (c: { doc: string; voice: string; index: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'downloadProgress', fn: (p: { part: string; loaded: number; total: number }) => void): Promise<PluginListenerHandle>;
}

export const Prep = registerPlugin<PrepPlugin>('ReadAloudPrep');

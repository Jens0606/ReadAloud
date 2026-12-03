import { getSetting, setSetting } from './db';
import { isApp } from './platform';

/** builtin = ReadAloud's own voices; device = browser speech (website);
 *  native = the tablet's speech engine (Android app). */
export type EngineKind = 'builtin' | 'device' | 'native';

export interface Settings {
  rate: number;
  /** Which voice system reads aloud. */
  engine: EngineKind;
  /** Built-in (Piper) voice id. */
  builtinVoice: string | null;
  /** Device (Web Speech) voice. */
  voiceURI: string | null;
  /** Tablet speech engine voice name (Android app). */
  nativeVoice: string | null;
  autoScroll: boolean;
  /** Prepare natural-voice audio automatically for newly added documents. */
  autoPrepare: boolean;
}

const DEFAULTS: Settings = {
  rate: 1,
  engine: isApp ? 'native' : 'builtin',
  builtinVoice: null,
  voiceURI: null,
  nativeVoice: null,
  autoScroll: true,
  autoPrepare: true,
};

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  const saved = await getSetting<Partial<Settings>>('settings', {});
  current = { ...DEFAULTS, ...saved };
  // Browser speech is not available in the app, the tablet engine not on the website.
  if (isApp && current.engine === 'device') current.engine = 'native';
  if (!isApp && current.engine === 'native') current.engine = 'builtin';
  return current;
}

export function settings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  setSetting('settings', current);
  listeners.forEach((l) => l(current));
}

export function onSettings(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

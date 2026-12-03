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
  /** How the document is shown: real PDF pages or reflowed text. */
  view: 'pages' | 'text';
  /** Page view zoom (1 = fit width). */
  pageZoom: number;
  /** Last highlight colour used. */
  hlColor: import('./types').HighlightColor;
  notesOpen: boolean;
  /** How hard the tablet works when preparing audio in the background. */
  effort: Effort;
  /** Only prepare audio while the tablet is charging. */
  prepOnlyCharging: boolean;
}

export type Effort = 'gentle' | 'balanced' | 'fast';

const DEFAULTS: Settings = {
  rate: 1,
  engine: isApp ? 'native' : 'builtin',
  builtinVoice: null,
  voiceURI: null,
  nativeVoice: null,
  autoScroll: true,
  autoPrepare: true,
  view: 'pages',
  pageZoom: 1,
  hlColor: 'yellow',
  notesOpen: false,
  effort: 'balanced',
  prepOnlyCharging: false,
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

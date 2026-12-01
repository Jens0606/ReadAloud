import { getSetting, setSetting } from './db';

export type EngineKind = 'builtin' | 'device';

export interface Settings {
  rate: number;
  /** Which voice system reads aloud. */
  engine: EngineKind;
  /** Built-in (Piper) voice id. */
  builtinVoice: string | null;
  /** Device (Web Speech) voice. */
  voiceURI: string | null;
  autoScroll: boolean;
}

const DEFAULTS: Settings = { rate: 1, engine: 'builtin', builtinVoice: null, voiceURI: null, autoScroll: true };

let current: Settings = { ...DEFAULTS };
const listeners = new Set<(s: Settings) => void>();

export async function loadSettings(): Promise<Settings> {
  const saved = await getSetting<Partial<Settings>>('settings', {});
  current = { ...DEFAULTS, ...saved };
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

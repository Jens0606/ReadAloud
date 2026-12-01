export interface VoiceGroup {
  lang: string;
  label: string;
  voices: SpeechSynthesisVoice[];
}

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

/** Voices load asynchronously (especially on Android), so wait for them. */
export function loadVoices(timeoutMs = 3000): Promise<SpeechSynthesisVoice[]> {
  if (!speechSupported()) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      clearTimeout(t);
      resolve(speechSynthesis.getVoices());
    };
    const t = setTimeout(done, timeoutMs);
    speechSynthesis.addEventListener('voiceschanged', done);
  });
}

const displayNames = (() => {
  try {
    return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' });
  } catch {
    return null;
  }
})();

export function languageLabel(lang: string): string {
  const tag = lang.replace('_', '-');
  try {
    return displayNames?.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** Groups voices by language; the user's own language comes first, then English. */
export function groupVoices(voices: SpeechSynthesisVoice[]): VoiceGroup[] {
  const map = new Map<string, SpeechSynthesisVoice[]>();
  for (const v of voices) {
    const lang = (v.lang || 'und').replace('_', '-');
    if (!map.has(lang)) map.set(lang, []);
    map.get(lang)!.push(v);
  }
  const userLang = (navigator.language || 'en').toLowerCase();
  const rank = (lang: string) => {
    const l = lang.toLowerCase();
    if (l === userLang) return 0;
    if (l.split('-')[0] === userLang.split('-')[0]) return 1;
    if (l.startsWith('en')) return 2;
    return 3;
  };
  return [...map.entries()]
    .map(([lang, vs]) => ({
      lang,
      label: languageLabel(lang),
      voices: vs.sort((a, b) => Number(b.localService) - Number(a.localService) || a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => rank(a.lang) - rank(b.lang) || a.label.localeCompare(b.label));
}

export function voiceLabel(v: SpeechSynthesisVoice): string {
  return v.name + (v.localService ? '' : ' (online)');
}

/** Picks the saved voice, else a sensible on-device default. */
export function pickVoice(voices: SpeechSynthesisVoice[], savedURI: string | null): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  if (savedURI) {
    const v = voices.find((x) => x.voiceURI === savedURI) ?? voices.find((x) => x.name === savedURI);
    if (v) return v;
  }
  const user = (navigator.language || 'en').toLowerCase();
  const local = voices.filter((v) => v.localService);
  const pool = local.length ? local : voices;
  return (
    pool.find((v) => v.default && v.lang.toLowerCase().startsWith(user.split('-')[0])) ??
    pool.find((v) => v.lang.toLowerCase().replace('_', '-') === user) ??
    pool.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    pool.find((v) => v.default) ??
    pool[0]
  );
}

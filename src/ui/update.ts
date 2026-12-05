// The Android app is installed from a file, so it cannot update itself. Now
// and then it asks where its releases are published whether a newer version
// exists, and offers the download. (The website is always the newest version.)
import { isApp } from '../platform';
import { h, icon } from './dom';

export const APK_URL = 'https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk';
const LATEST = 'https://api.github.com/repos/Jens0606/ReadAloud/releases/latest';
const KEY = 'ra-update';
const CHECK_EVERY = 12 * 3600_000;
const ASK_AGAIN_AFTER = 3 * 86_400_000;

interface Known {
  checkedAt: number;
  /** the newest version there is: the N of "1.0.N" */
  latest: number;
  /** a version the reader said "later" to, and when */
  later?: { n: number; at: number };
}

/** "1.0.12 · 5 Dec 2026 · abc123" or "app-v1.0.12" → 12; null for a build without a number. */
export function versionNumber(text: string | null | undefined): number | null {
  const m = /(?:^|v)1\.0\.(\d+)/.exec(text ?? '');
  return m ? Number(m[1]) : null;
}

/** Should the banner be shown now? */
export function shouldOffer(current: number | null, known: Known | null, now: number): boolean {
  if (current === null || !known || known.latest <= current) return false;
  const later = known.later;
  return !(later && later.n === known.latest && now - later.at < ASK_AGAIN_AFTER);
}

function load(): Known | null {
  try {
    const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Known | null;
    return k && typeof k.latest === 'number' && typeof k.checkedAt === 'number' ? k : null;
  } catch {
    return null;
  }
}
function save(k: Known) {
  try { localStorage.setItem(KEY, JSON.stringify(k)); } catch { /* not kept; asked again next time */ }
}

async function check(known: Known | null): Promise<Known | null> {
  if (known && Date.now() - known.checkedAt < CHECK_EVERY) return known;
  try {
    const res = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', cache: 'no-store' });
    if (!res.ok) return known;
    const latest = versionNumber((await res.json() as { tag_name?: string }).tag_name);
    if (latest === null) return known;
    const next: Known = { checkedAt: Date.now(), latest, later: known?.later };
    save(next);
    return next;
  } catch {
    return known; // no internet: ask again another time
  }
}

/** A line at the top of the library, empty until a newer version is known. */
export function updateBanner(): HTMLElement {
  const el = h('div', { class: 'update-banner', hidden: true, role: 'status' });
  const current = versionNumber(String(import.meta.env.VITE_BUILD ?? ''));
  if (!isApp || current === null) return el;
  const show = (known: Known | null) => {
    if (!shouldOffer(current, known, Date.now()) || !known) return;
    const get = h('a', { class: 'btn primary small', href: APK_URL, target: '_blank', rel: 'noopener' }, icon('download'), 'Get the update');
    const later = h('button', { class: 'btn small', type: 'button' }, 'Later');
    later.onclick = () => {
      save({ ...known, later: { n: known.latest, at: Date.now() } });
      el.hidden = true;
    };
    el.replaceChildren(
      h('div', { class: 'update-text' },
        h('strong', {}, `A newer version of ReadAloud is ready (1.0.${known.latest}).`),
        h('small', {}, `You have 1.0.${current}. Tap “Get the update”, open the downloaded file and tap “Update”. Your documents, audio and notes are kept.`)),
      h('div', { class: 'update-actions' }, later, get));
    el.hidden = false;
  };
  const known = load();
  show(known);
  check(known).then((k) => { if (el.hidden) show(k); });
  return el;
}

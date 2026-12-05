// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The notice only exists in the Android app.
vi.mock('../src/platform', () => ({ isApp: true }));

import { APK_URL, shouldOffer, updateBanner, versionNumber } from '../src/ui/update';

const DAY = 86_400_000;
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const release = (tag: string) => vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ tag_name: tag }) }));

beforeEach(() => {
  localStorage.clear();
  vi.stubEnv('VITE_BUILD', '1.0.12 · 5 Dec 2026 · 63d2265');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the update notice', () => {
  it('reads the version from the app and from a release', () => {
    expect(versionNumber('1.0.12 · 5 Dec 2026 · 63d2265')).toBe(12);
    expect(versionNumber('app-v1.0.13')).toBe(13);
    expect(versionNumber('v1.0.7')).toBe(7);
    expect(versionNumber('dev')).toBeNull();
    expect(versionNumber('')).toBeNull();
    expect(versionNumber(null)).toBeNull();
    expect(versionNumber('11.0.5')).toBeNull();
  });

  it('offers a newer version, and leaves the reader in peace for three days after “Later”', () => {
    const now = 100 * DAY;
    expect(shouldOffer(12, { checkedAt: now, latest: 13 }, now)).toBe(true);
    expect(shouldOffer(13, { checkedAt: now, latest: 13 }, now)).toBe(false);
    expect(shouldOffer(14, { checkedAt: now, latest: 13 }, now)).toBe(false);
    expect(shouldOffer(null, { checkedAt: now, latest: 13 }, now)).toBe(false);
    expect(shouldOffer(12, null, now)).toBe(false);
    expect(shouldOffer(12, { checkedAt: now, latest: 13, later: { n: 13, at: now - DAY } }, now)).toBe(false);
    expect(shouldOffer(12, { checkedAt: now, latest: 13, later: { n: 13, at: now - 4 * DAY } }, now)).toBe(true);
    // "Later" was said to an older version; a newer one is offered at once
    expect(shouldOffer(12, { checkedAt: now, latest: 14, later: { n: 13, at: now - DAY } }, now)).toBe(true);
  });

  it('stays out of sight when the app is the newest version', async () => {
    const fetch = release('app-v1.0.12');
    vi.stubGlobal('fetch', fetch);
    const el = updateBanner();
    await settle();
    expect(el.hidden).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toBe('https://api.github.com/repos/Jens0606/ReadAloud/releases/latest');
    expect(JSON.parse(localStorage.getItem('ra-update')!).latest).toBe(12);
  });

  it('says so when a newer version is out, with the download, and asks only twice a day', async () => {
    const fetch = release('app-v1.0.13');
    vi.stubGlobal('fetch', fetch);
    const el = updateBanner();
    expect(el.hidden).toBe(true);
    await settle();
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain('A newer version of ReadAloud is ready (1.0.13).');
    expect(el.textContent).toContain('You have 1.0.12.');
    const link = el.querySelector('a')!;
    expect(link.getAttribute('href')).toBe(APK_URL);
    expect(APK_URL).toBe('https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk');

    // opening the library again shows it at once, without asking again
    const again = updateBanner();
    expect(again.hidden).toBe(false);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);

    // half a day later it asks again
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 13 * 3600_000);
    updateBanner();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('goes away with “Later” and comes back after three days', async () => {
    vi.stubGlobal('fetch', release('app-v1.0.13'));
    const el = updateBanner();
    await settle();
    const later = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Later')!;
    later.click();
    expect(el.hidden).toBe(true);
    const next = updateBanner();
    await settle();
    expect(next.hidden).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3 * DAY + 60_000);
    const afterwards = updateBanner();
    await settle();
    expect(afterwards.hidden).toBe(false);
  });

  it('keeps quiet without internet, and for a build that has no version number', async () => {
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', offline);
    const el = updateBanner();
    await settle();
    expect(el.hidden).toBe(true);
    expect(offline).toHaveBeenCalledTimes(1);

    const refused = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }));
    vi.stubGlobal('fetch', refused);
    expect((await (async () => { const b = updateBanner(); await settle(); return b; })()).hidden).toBe(true);

    vi.stubEnv('VITE_BUILD', 'dev');
    const never = release('app-v1.0.99');
    vi.stubGlobal('fetch', never);
    const dev = updateBanner();
    await settle();
    expect(dev.hidden).toBe(true);
    expect(never).not.toHaveBeenCalled();
  });
});

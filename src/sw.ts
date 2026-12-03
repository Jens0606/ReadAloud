/// <reference lib="webworker" />
// ReadAloud service worker.
//  1. Makes the app work offline (app files are stored on install).
//  2. Adds the "cross-origin isolation" headers that GitHub Pages cannot
//     send, so the voice engine may use all processor cores.
export {};
type Entry = { url: string; revision: string | null };
declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Entry[] };

const APP_CACHE = 'readaloud-app-v1';
const RUNTIME_CACHE = 'readaloud-runtime-v1';
const scope = new URL(self.registration.scope);
const manifest = self.__WB_MANIFEST;
const appUrls = manifest.map((e: Entry) => new URL(e.url, scope).href);

self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE);
      // Re-fetch entries whose revision changed; hashed files never change.
      await Promise.all(
        manifest.map(async (e: Entry) => {
          const url = new URL(e.url, scope).href;
          const key = e.revision ? `${url}?__rev=${e.revision}` : url;
          if (await cache.match(key)) return;
          const res = await fetch(url, { cache: 'reload' });
          if (res.ok) await cache.put(key, res);
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE);
      const keep = new Set(manifest.map((e: Entry) => {
        const url = new URL(e.url, scope).href;
        return e.revision ? `${url}?__rev=${e.revision}` : url;
      }));
      for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
      await self.clients.claim();
    })(),
  );
});

function isolate(res: Response): Response {
  if (res.status === 0 || res.type === 'opaque') return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function fromAppCache(url: string): Promise<Response | undefined> {
  const cache = await caches.open(APP_CACHE);
  const entry = manifest.find((e: Entry) => new URL(e.url, scope).href === url);
  if (!entry) return undefined;
  return cache.match(entry.revision ? `${url}?__rev=${entry.revision}` : url);
}

self.addEventListener('fetch', (event: FetchEvent) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);

  // Large voice models are stored by the voice engine itself; pass through.
  if (path.startsWith('voices/') && !path.endsWith('index.json')) {
    event.respondWith(fetch(req).then(isolate));
    return;
  }

  event.respondWith(
    (async () => {
      // Pages: network first (to get updates), offline copy as fallback.
      if (req.mode === 'navigate') {
        try {
          return isolate(await fetch(req));
        } catch {
          const shell = await fromAppCache(new URL('index.html', scope).href);
          return isolate(shell ?? new Response('Offline', { status: 503 }));
        }
      }
      const clean = url.origin + url.pathname;
      if (appUrls.includes(clean)) {
        const hit = await fromAppCache(clean);
        if (hit) return isolate(hit);
      }
      // Engine files (OCR, voice engine) and the voice list: cache on first use.
      if (path.startsWith('ocr/') || path.startsWith('tts/') || path.startsWith('pdfjs/') || path === 'voices/index.json') {
        const cache = await caches.open(RUNTIME_CACHE);
        const hit = await cache.match(req);
        if (hit && path !== 'voices/index.json') return isolate(hit);
        try {
          const res = await fetch(req);
          if (res.ok) await cache.put(req, res.clone()).catch(() => {});
          return isolate(res);
        } catch (e) {
          if (hit) return isolate(hit);
          throw e;
        }
      }
      return isolate(await fetch(req));
    })(),
  );
});

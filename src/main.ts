import './styles.css';
import { requestPersistence } from './db';
import { loadSettings } from './settings';
import { isApp } from './platform';
import { renderLibrary } from './ui/library';
import { renderReader, type Dispose } from './ui/reader';

const root = document.getElementById('app')!;
let dispose: Dispose | null = null;

async function route() {
  dispose?.();
  dispose = null;
  root.className = '';
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const m = location.hash.match(/^#\/read\/([\w-]+)/);
  window.scrollTo(0, 0);
  if (m) dispose = await renderReader(root, m[1]);
  else await renderLibrary(root);
}

window.addEventListener('hashchange', route);
loadSettings().then(() => {
  route();
  // Resume preparing audio where it left off.
  import('./tts/preparer').then(({ preparer }) => preparer.init());
});
// In the app, the voice engine needs the isolation headers added by the
// native side; if the first page load missed them, reload once.
if (isApp && !self.crossOriginIsolated) {
  let again = false;
  try { again = sessionStorage.getItem('ra-coi-reload') === '1'; sessionStorage.setItem('ra-coi-reload', '1'); } catch { /* ignore */ }
  if (!again) setTimeout(() => location.reload(), 300);
}
requestPersistence();

// Service worker: offline support, and the headers that let the voice engine
// use all processor cores. The first time it takes control, reload once so
// the page runs with those headers.
if ('serviceWorker' in navigator && !isApp) {
  const base = import.meta.env.BASE_URL;
  navigator.serviceWorker.register(base + 'sw.js', { scope: base }).catch((e) => console.warn('SW', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    let reloaded = false;
    try { reloaded = sessionStorage.getItem('ra-sw-reload') === '1'; sessionStorage.setItem('ra-sw-reload', '1'); } catch { /* ignore */ }
    if (!self.crossOriginIsolated && !reloaded) location.reload();
  });
}

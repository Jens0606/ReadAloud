import './styles.css';
import './fonts.css';
import { requestPersistence } from './db';
import { applyLook, paperFor, type Look } from './look';
import { setBarStyle } from './screen';
import { loadSettings, onSettings } from './settings';
import { isApp } from './platform';
import { initIncoming, setIncomingConsumer } from './incoming';
import { renderLibrary } from './ui/library';
import { renderReader, type Dispose } from './ui/reader';

const root = document.getElementById('app')!;
let dispose: Dispose | null = null;

let routeNo = 0;
async function route() {
  const mine = ++routeNo;
  dispose?.();
  dispose = null;
  // What another app hands over waits until the library is on screen (it does the adding).
  setIncomingConsumer(null);
  root.className = '';
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const m = location.hash.match(/^#\/read\/([\w-]+)/);
  window.scrollTo(0, 0);
  if (m) {
    const d = await renderReader(root, m[1]);
    // The user went elsewhere while the document was being got ready: that screen must not come back.
    if (mine !== routeNo) d();
    else dispose = d;
  } else await renderLibrary(root);
}

// The background colour and reading font. A copy is kept where it can be read
// at once, so the app does not flash white before the settings have loaded.
let lookKey = '';
function showLook(l: Look, first = false) {
  const look: Look = { paper: l.paper, tintPages: l.tintPages, font: l.font, fontSize: l.fontSize, lineHeight: l.lineHeight, textWidth: l.textWidth };
  const key = JSON.stringify(look);
  if (key === lookKey) return;
  lookKey = key;
  applyLook(look);
  if (!first) setBarStyle(paperFor(look.paper)?.dark ?? null);
  try { localStorage.setItem('ra-look', key); } catch { /* private mode */ }
}
try {
  const saved = localStorage.getItem('ra-look');
  if (saved) showLook(JSON.parse(saved) as Look, true);
} catch { /* start with the standard look */ }

window.addEventListener('hashchange', route);
loadSettings().then((s) => {
  lookKey = '';
  showLook(s);
  onSettings(showLook);
  route();
  // A file or a link handed over by another app, or dropped onto the app, is added in the library.
  initIncoming(() => { if (/^#\/read\//.test(location.hash)) location.hash = '#/'; });
  // Resume preparing audio where it left off.
  import('./tts/preparer').then(({ preparer }) => preparer.init());
});
// Ask the browser to keep our data even when the device is low on space.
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

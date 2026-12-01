import './styles.css';
import { requestPersistence } from './db';
import { loadSettings } from './settings';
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
loadSettings().then(route);
requestPersistence();

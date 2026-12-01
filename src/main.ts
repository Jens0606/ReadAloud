import './styles.css';
import { requestPersistence } from './db';
import { renderLibrary } from './ui/library';
import { renderReader } from './ui/reader';

const root = document.getElementById('app')!;

async function route() {
  const m = location.hash.match(/^#\/read\/([\w-]+)/);
  window.scrollTo(0, 0);
  if (m) await renderReader(root, m[1]);
  else await renderLibrary(root);
}

window.addEventListener('hashchange', route);
route();
requestPersistence();

// A short tour of the app: shown once to someone who starts with an empty
// library, and any time from the "?" button in the library.
import { isApp } from '../platform';
import { settings, updateSettings } from '../settings';
import { openDialog } from './dialogs';
import { h, icon, toast } from './dom';

interface Step { icon: string; title: string; text: string[] }

const steps = (): Step[] => [
  {
    icon: 'book',
    title: 'Welcome to ReadAloud',
    text: [
      'ReadAloud reads your documents to you, and lets you mark them the way you would on paper.',
      'Everything you add stays on this tablet. Your documents and notes are never sent anywhere.',
    ],
  },
  {
    icon: 'plus',
    title: 'Add something to read',
    text: [
      'Tap “Add” at the top right. You can add a PDF, a Word file or an e-book from your tablet, the address of a web article, text you copied, or photos of printed pages.',
      isApp
        ? 'From another app it is even quicker: tap Share (or “Open with”) there and choose ReadAloud.'
        : 'You can also drag files onto this page.',
    ],
  },
  {
    icon: 'play',
    title: 'Listen',
    text: [
      'Open a document and tap the play button. The sentence being read is marked, and tapping any sentence starts reading there.',
      'Next to it: back and forward 30 seconds, previous and next chapter, the speed, and a moon for the sleep timer. Reading carries on with the screen off.',
      'The music note opens Sound: calm alpha waves for focus and built-in classical pieces, each with its own volume slider, separate from the voice. It works with no internet.',
    ],
  },
  {
    icon: 'highlighter',
    title: 'Highlight and take notes',
    text: [
      'The highlighter button at the top opens the tools: highlight, underline, cross out, draw, and sticky notes. With the S Pen, simply drag over the words.',
      'The notes button lists everything you marked. From there you can save a summary of your notes as a Word or PDF file.',
    ],
  },
  {
    icon: 'box',
    title: 'Make it yours, and keep it safe',
    text: [
      '“Aa” at the top of a document changes the background colour, the font and the size.',
      '“Backup” in the library puts all your documents, highlights and notes into one file that you can restore on this or a new tablet.',
    ],
  },
];

/** Opens the tour. It can be left at any step. */
export function showTour(): HTMLDialogElement {
  const list = steps();
  let at = 0;
  const pic = h('div', { class: 'tour-icon' });
  const title = h('h2', {});
  const body = h('div', { class: 'tour-text' });
  const dots = h('div', { class: 'tour-dots', 'aria-hidden': 'true' }, ...list.map(() => h('i', {})));
  const count = h('span', { class: 'tour-count' });
  const back = h('button', { class: 'btn', type: 'button' }, 'Back');
  const next = h('button', { class: 'btn primary tour-next', type: 'button' }, 'Next');
  const skip = h('button', { class: 'link-btn tour-skip', type: 'button' }, 'Skip the tour');
  const draw = () => {
    const s = list[at];
    pic.replaceChildren(icon(s.icon));
    title.textContent = s.title;
    body.replaceChildren(...s.text.map((t) => h('p', {}, t)));
    Array.from(dots.children).forEach((d, i) => d.classList.toggle('on', i === at));
    count.textContent = `${at + 1} of ${list.length}`;
    back.hidden = at === 0;
    skip.hidden = at === list.length - 1;
    next.textContent = at === list.length - 1 ? 'Start reading' : 'Next';
  };
  const d = openDialog(h('div', { class: 'tour', 'aria-live': 'polite' },
    pic, title, body,
    h('div', { class: 'tour-progress' }, dots, count),
    h('div', { class: 'dialog-actions' }, skip, h('span', { class: 'spacer' }), back, next)));
  d.classList.add('tour-dialog');
  back.onclick = () => { at = Math.max(0, at - 1); draw(); };
  next.onclick = () => {
    if (at === list.length - 1) return d.close();
    at++;
    draw();
  };
  skip.onclick = () => d.close();
  d.addEventListener('close', () => { if (!settings().tourSeen) updateSettings({ tourSeen: true }); });
  draw();
  next.focus();
  return d;
}

/**
 * The first time the app is opened: the tour, when there is nothing in the
 * library yet. Someone who already uses ReadAloud gets one line about what is
 * new instead.
 */
export function maybeShowTour(documents: number) {
  if (settings().tourSeen) return;
  if (documents === 0) {
    // The website reloads itself once on the very first visit (when its offline
    // support switches on); the tour waits for that rather than starting twice.
    const settling = !isApp && 'serviceWorker' in navigator && !navigator.serviceWorker.controller;
    if (!settling) showTour();
    else {
      setTimeout(() => {
        if (!settings().tourSeen && !document.querySelector('dialog[open]') && !/^#\/read\//.test(location.hash)) showTour();
      }, 4000);
    }
    return;
  }
  updateSettings({ tourSeen: true });
  toast('New: “Add” now also takes Word files, e-books, web articles, text you copied and photos of pages.', 12000, 'news', { label: 'Show me', run: () => showTour() });
}

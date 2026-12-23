import { deleteDoc, listDocs, updateDoc } from '../db';
import { importFile, importFromWeb, importPictures, importText, kindOfFile, reextract, sniffKind, SourceError, whyNot, type FileKind, type ImportOutcome } from '../importer';
import type { ExtractProgress } from '../extract';
import { setIncomingConsumer, type Incoming } from '../incoming';
import { KIND_LABEL } from '../sources/kinds';
import { cleanUrl } from '../sources/web';
import { sourceOf, type DocMeta } from '../types';
import { addMenu, pasteDialog, scanDialog, webDialog } from './add';
import { confirmDialog, menu, openDialog, promptDialog } from './dialogs';
import { maybeShowTour, showTour } from './tour';
import { updateBanner } from './update';
import { h, icon, relativeTime, toast } from './dom';
import { isApp } from '../platform';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { preparer, formatEta, type PrepStatus } from '../tts/preparer';
import { findVoice } from '../tts/builtin';
import { deleteAudio } from '../db';
import { settings, updateSettings, type LibSort } from '../settings';
import { continueReading, folderCounts, folderName, inFilter, searchDocs, sortDocs, type FolderFilter } from '../library';
import { voiceSetupDialog } from './voice-setup';
import { openPrepSettings } from './prep-settings';
import { ambient } from '../music/ambient';
import { openSound } from './sound';
import { openStorage, restoreFromFile } from './storage';
import { lastBackup } from '../backup';
import { speedBanner } from './speed-banner';

/** The "audio prepared" lines of the cards on screen, by document. */
let prepEls = new Map<string, HTMLElement>();
preparer.addEventListener('status', (e) => {
  const st = (e as CustomEvent<PrepStatus>).detail;
  const el = prepEls.get(st.docId);
  if (el) renderPrep(el, st.docId, st);
});

// What the library is showing. Kept while the app is open, so coming back from a document shows the same list.
let filter: FolderFilter = { kind: 'all' };
let query = '';

const SORTS: { id: LibSort; label: string }[] = [
  { id: 'opened', label: 'Last opened' },
  { id: 'added', label: 'Newest first' },
  { id: 'title', label: 'Title (A–Z)' },
  { id: 'progress', label: 'Least read first' },
];

/** The "audio prepared" line on a library card. */
async function renderPrep(el: HTMLElement, docId: string, st?: PrepStatus) {
  const s = st ?? (await preparer.status(docId));
  const voice = (await findVoice(s.voiceId))?.name;
  const pct = s.total ? Math.floor((s.done / s.total) * 100) : 0;
  const btn = (label: string, fn: () => void, primary = false) =>
    h('button', { class: primary ? 'btn small primary' : 'btn small', type: 'button', onclick: (ev: Event) => { ev.stopPropagation(); fn(); } }, label);
  const choose = async () => {
    const id = await voiceSetupDialog();
    if (id) preparer.start(docId);
  };
  let text = '';
  let action: HTMLElement | null = null;
  switch (s.state) {
    case 'done': {
      const chosen = settings().builtinVoice;
      if (chosen && s.voiceId && chosen !== s.voiceId) {
        // Prepared in another voice than the one now chosen.
        const now = (await findVoice(chosen))?.name ?? 'the chosen voice';
        text = `🔊 Audio ready in ${voice ?? 'another voice'} · not yet in ${now}`;
        action = btn(`Prepare in ${now}`, () => preparer.start(docId));
      } else text = `🔊 Audio ready${voice ? ` (${voice})` : ''}: plays instantly`;
      break;
    }
    case 'running':
      text = `Preparing audio${voice ? ` (${voice})` : ''}: ${pct}%${s.eta ? ` · ${formatEta(s.eta)}` : ''}`;
      action = btn('Pause', () => preparer.pause(docId));
      break;
    case 'queued':
      text = `Waiting to prepare audio (${pct}% done)`;
      action = btn('Pause', () => preparer.pause(docId));
      break;
    case 'hot':
      text = `Audio ${pct}% · paused while the tablet cools down (continues by itself)`;
      action = btn('Pause', () => preparer.pause(docId));
      break;
    case 'battery':
      text = `Audio ${pct}% · paused: battery low. Plug in to continue`;
      action = btn('Pause', () => preparer.pause(docId));
      break;
    case 'charger':
      text = `Audio ${pct}% · waiting for the charger`;
      action = btn('Pause', () => preparer.pause(docId));
      break;
    case 'needs-voice':
      text = s.done > 0 ? `Audio ${pct}% prepared · the voice needs to be downloaded to continue` : 'Audio not prepared yet';
      action = btn(s.done > 0 ? 'Download voice' : 'Prepare audio', choose, true);
      break;
    case 'error':
      text = `Audio paused: ${s.message ?? 'error'}`;
      action = btn('Try again', () => preparer.start(docId), true);
      break;
    default:
      text = s.done > 0 ? `Audio ${pct}% prepared${voice ? ` (${voice})` : ''}` : 'Audio not prepared yet';
      action = btn(s.done > 0 ? 'Continue' : 'Prepare audio', () => (s.voiceId ? preparer.start(docId) : choose()), true);
  }
  const bar = ['running', 'queued', 'hot', 'battery', 'charger'].includes(s.state) || (s.done > 0 && s.state !== 'done')
    ? h('div', { class: 'progress thin' }, h('div', { class: 'progress-fill', style: `width:${pct}%` }))
    : null;
  const detail = (s.state === 'running' || s.state === 'queued') && s.detail ? h('div', { class: 'prep-detail' }, s.detail) : '';
  el.replaceChildren(h('div', { class: 'prep-row' }, h('span', { class: 'prep-text' }, text), action), bar ?? '', detail);
}

export async function renderLibrary(root: HTMLElement) {
  const fileInput = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const addBtn = h('button', { class: 'btn primary big add-btn', type: 'button' }, icon('plus'), 'Add');
  addBtn.onclick = async () => {
    const choice = await addMenu();
    if (choice === 'files') fileInput.click();
    else if (choice === 'paste') addPasted();
    else if (choice === 'web') addFromWeb();
    else if (choice === 'scan') addScan();
  };
  const helpBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'How ReadAloud works', title: 'How ReadAloud works' }, icon('help'));
  helpBtn.onclick = () => showTour();

  const musicBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Sound: alpha waves and music', title: 'Sound: alpha waves and music', 'aria-pressed': String(ambient.playing) }, icon('music'));
  musicBtn.onclick = () => openSound();
  ambient.onChange(() => { if (musicBtn.isConnected) musicBtn.setAttribute('aria-pressed', String(ambient.playing)); });
  const prepBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Audio preparation settings', title: 'Audio preparation' }, icon('settings'));
  prepBtn.onclick = () => openPrepSettings();
  const storageBtn = h('button', { class: 'btn storage-btn', type: 'button', 'aria-label': 'Storage and backup', title: 'Storage and backup' }, icon('box'), h('span', {}, 'Backup'));
  storageBtn.onclick = () => openStorage(refresh);

  const search = h('input', { type: 'search', class: 'text-input lib-search', placeholder: 'Search your library', 'aria-label': 'Search your library', value: query, enterkeyhint: 'search' });
  search.oninput = () => { query = search.value; draw(); };
  search.onkeydown = (e) => { if (e.key === 'Enter') search.blur(); }; // puts the on-screen keyboard away
  const sort = h('select', { class: 'lib-sort', 'aria-label': 'Sort by' });
  for (const o of SORTS) sort.append(h('option', { value: o.id, selected: settings().libSort === o.id }, o.label));
  sort.onchange = () => { updateSettings({ libSort: sort.value as LibSort }); draw(); };
  const tools = h('div', { class: 'lib-tools', hidden: true },
    h('label', { class: 'lib-search-wrap' }, icon('search'), search),
    h('label', { class: 'lib-sort-wrap' }, h('span', {}, 'Sort'), sort),
  );
  const chips = h('div', { class: 'lib-folders', hidden: true, role: 'toolbar', 'aria-label': 'Folders' });
  const resume = h('section', { class: 'lib-continue', hidden: true, 'aria-label': 'Continue reading' });
  const heading = h('h2', { class: 'lib-heading', hidden: true });
  const grid = h('div', { class: 'grid', role: 'list' });
  const status = h('div', { class: 'import-status', hidden: true, role: 'status', 'aria-live': 'polite' });

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('h1', { class: 'brand' }, icon('book'), 'ReadAloud'),
      h('div', { class: 'spacer' }),
      helpBtn,
      musicBtn,
      prepBtn,
      storageBtn,
      isApp ? null : h('a', {
        class: 'btn get-app', href: 'https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk',
        title: 'Download the Android app (instant reading with your tablet’s voices)',
      }, 'Get the Android app'),
      addBtn,
      fileInput,
    ),
    h('main', { class: 'library' }, updateBanner(), speedBanner(), status, tools, chips, resume, heading, grid),
  );

  let all: DocMeta[] = [];
  let cards = new Map<string, HTMLElement>();
  const coverUrls = new Map<string, string>();

  async function refresh() {
    all = await listDocs();
    coverUrls.forEach((u) => URL.revokeObjectURL(u));
    coverUrls.clear();
    cards = new Map();
    prepEls = new Map();
    draw();
    // A dot on the Backup button when there are documents and no recent backup.
    lastBackup().then((info) => {
      const due = all.length > 0 && (!info || Date.now() - info.at > 30 * 86_400_000);
      storageBtn.classList.toggle('due', due);
      storageBtn.title = due ? (info ? 'Storage and backup: the last backup is more than a month old' : 'Storage and backup: no backup made yet') : 'Storage and backup';
    }).catch(() => {});
  }

  /** Shows the documents that fit the folder, the search and the order chosen. */
  function draw() {
    const s = settings();
    const folders = folderCounts(all, s.folders);
    if (filter.kind === 'folder' && !folders.some((f) => f.name === (filter as { name: string }).name)) filter = { kind: 'all' };
    if (filter.kind === 'none' && (folders.length === 0 || all.every((d) => d.folder))) filter = { kind: 'all' };
    const searching = query.trim() !== '';
    if (sort.value !== s.libSort) sort.value = s.libSort; // the settings may have come from a backup
    tools.hidden = chips.hidden = all.length === 0;
    drawFolders(folders, searching);

    if (all.length === 0) {
      resume.hidden = heading.hidden = true;
      const restore = h('button', { class: 'btn', type: 'button' }, icon('refresh'), 'Restore from a backup file');
      restore.onclick = () => openStorage(refresh);
      grid.replaceChildren(
        h('div', { class: 'empty' },
          icon('book'),
          h('h2', {}, 'Your library is empty'),
          h('p', {}, 'Tap “Add” to bring in a PDF, a Word file, an e-book, a web article, text you copied, or photos of pages. Everything is stored only on this device.'),
          h('p', {}, 'Used ReadAloud before and kept a backup?'),
          restore,
        ),
      );
      return;
    }

    // A search looks through every folder.
    const pool = searching ? all : all.filter((d) => inFilter(d, filter));
    const shown = sortDocs(searchDocs(pool, query), s.libSort);
    grid.classList.toggle('in-folder', !searching && filter.kind !== 'all');

    const started = !searching && filter.kind === 'all' && all.length >= 4 ? continueReading(all, 4) : [];
    resume.hidden = started.length === 0;
    if (started.length) {
      resume.replaceChildren(h('h2', { class: 'lib-heading' }, 'Continue reading'), h('div', { class: 'continue-row' }, ...started.map(resumeCard)));
    }
    heading.hidden = !(started.length || searching);
    heading.textContent = searching
      ? shown.length === 0 ? '' : `${shown.length} of ${all.length} document${all.length === 1 ? '' : 's'} match “${query.trim()}”`
      : 'All documents';

    if (shown.length === 0) {
      grid.replaceChildren(searching
        ? h('div', { class: 'empty small' },
            icon('search'),
            h('h2', {}, `Nothing found for “${query.trim()}”`),
            h('p', {}, 'The search looks at the titles and file names of your documents, in every folder. To search inside a document, open it and use the magnifying glass.'))
        : emptyFolder());
      return;
    }
    grid.replaceChildren(...shown.map((d) => {
      let c = cards.get(d.id);
      if (!c) cards.set(d.id, (c = card(d)));
      return c;
    }));
  }

  function emptyFolder(): HTMLElement {
    const name = filter.kind === 'folder' ? filter.name : '';
    const choose = h('button', { class: 'btn primary', type: 'button' }, icon('plus'), 'Choose documents…');
    choose.onclick = () => fillFolder(name);
    return h('div', { class: 'empty small' },
      icon('folder'),
      h('h2', {}, filter.kind === 'none' ? 'Every document is in a folder' : `“${name}” is empty`),
      filter.kind === 'folder' ? h('p', {}, 'Choose which documents belong here, or tap ⋮ on any document and pick “Move to folder”.') : null,
      filter.kind === 'folder' ? choose : null,
    );
  }

  // ----- folders -----

  function drawFolders(folders: { name: string; count: number }[], searching: boolean) {
    const chip = (label: string, count: number | null, f: FolderFilter, on: boolean) => {
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(on && !searching) }, label, count === null ? null : h('span', { class: 'chip-count' }, String(count)));
      b.onclick = () => {
        filter = f;
        if (query) { query = ''; search.value = ''; }
        draw();
      };
      return b;
    };
    const unfiled = all.filter((d) => !d.folder).length;
    chips.replaceChildren(chip('All', all.length, { kind: 'all' }, filter.kind === 'all'));
    for (const f of folders) {
      const on = filter.kind === 'folder' && filter.name === f.name;
      chips.append(chip(f.name, f.count, { kind: 'folder', name: f.name }, on));
      if (on && !searching) {
        const more = h('button', { class: 'icon-btn chip-more', type: 'button', 'aria-label': `Options for the folder ${f.name}` }, icon('more'));
        more.onclick = () => menu(more, [
          { label: 'Choose documents…', icon: icon('pages'), action: () => fillFolder(f.name) },
          { label: 'Rename folder', icon: icon('edit'), action: () => renameFolder(f.name) },
          { label: 'Delete folder', icon: icon('trash'), danger: true, action: () => deleteFolder(f.name, f.count) },
        ]);
        chips.append(more);
      }
    }
    if (folders.length > 0 && unfiled > 0 && unfiled < all.length) chips.append(chip('Not in a folder', unfiled, { kind: 'none' }, filter.kind === 'none'));
    const add = h('button', { class: 'chip add', type: 'button' }, icon('plus'), 'New folder');
    add.onclick = async () => {
      const name = await askFolderName('New folder', '', 'Create');
      if (!name) return;
      updateSettings({ folders: [...settings().folders, name] });
      filter = { kind: 'folder', name };
      query = ''; search.value = '';
      draw();
    };
    chips.append(add);
  }

  /** Asks for a folder name until it is usable or the dialog is cancelled. */
  async function askFolderName(title: string, value: string, ok: string, renaming?: string): Promise<string | null> {
    for (;;) {
      const typed = await promptDialog(title, value, ok);
      if (typed === null) return null;
      const known = folderCounts(all, settings().folders).map((f) => f.name);
      const r = folderName(typed, known, renaming);
      if ('name' in r) return r.name;
      toast(r.problem, 5000);
      value = typed;
    }
  }

  async function renameFolder(old: string) {
    const name = await askFolderName('Rename folder', old, 'Save', old);
    if (!name || name === old) return;
    for (const d of all) if (d.folder === old) await updateDoc(d.id, { folder: name });
    const list = settings().folders;
    updateSettings({ folders: list.includes(old) ? list.map((f) => (f === old ? name : f)) : [...list, name] });
    if (filter.kind === 'folder' && filter.name === old) filter = { kind: 'folder', name };
    refresh();
  }

  async function deleteFolder(name: string, count: number) {
    const ok = await confirmDialog(`Delete the folder “${name}”?`,
      count === 0 ? 'The folder is empty.' : `Its ${count} document${count === 1 ? ' is' : 's are'} kept: ${count === 1 ? 'it is' : 'they are'} only taken out of the folder.`,
      'Delete folder', true);
    if (!ok) return;
    for (const d of all) if (d.folder === name) await updateDoc(d.id, { folder: undefined });
    updateSettings({ folders: settings().folders.filter((f) => f !== name) });
    filter = { kind: 'all' };
    refresh();
  }

  /** One list of all documents with a tick for those in the folder. */
  function fillFolder(name: string) {
    const boxes = sortDocs(all, 'title').map((d) => {
      const box = h('input', { type: 'checkbox', checked: d.folder === name });
      const row = h('label', { class: 'pick-row' }, box, h('span', {}, h('strong', {}, d.title), d.folder && d.folder !== name ? h('small', {}, `Now in “${d.folder}”`) : null));
      return { d, box, row };
    });
    const save = h('button', { class: 'btn primary', type: 'button' }, 'Save');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const d = openDialog(h('div', {},
      h('h2', {}, `Documents in “${name}”`),
      h('p', { class: 'hint' }, 'Tick the documents that belong in this folder. A document is in one folder at a time.'),
      h('div', { class: 'pick-list' }, ...boxes.map((b) => b.row)),
      h('div', { class: 'dialog-actions' }, cancel, save)));
    d.classList.add('wide');
    cancel.onclick = () => d.close();
    save.onclick = async () => {
      save.disabled = true;
      for (const b of boxes) {
        if (b.box.checked && b.d.folder !== name) await updateDoc(b.d.id, { folder: name });
        else if (!b.box.checked && b.d.folder === name) await updateDoc(b.d.id, { folder: undefined });
      }
      if (!settings().folders.includes(name)) updateSettings({ folders: [...settings().folders, name] });
      d.close();
      refresh();
    };
  }

  /** The card menu's "Move to folder": pick a folder, none, or a new one. */
  function moveToFolder(doc: DocMeta) {
    const folders = folderCounts(all, settings().folders).map((f) => f.name);
    const list = h('div', { class: 'menu-list' });
    const d = openDialog(h('div', {}, h('h2', {}, 'Move to folder'), h('p', { class: 'hint' }, `“${doc.title}”`), list));
    const put = async (folder: string | undefined) => {
      d.close();
      if ((doc.folder ?? undefined) === folder) return;
      await updateDoc(doc.id, { folder });
      if (folder && !settings().folders.includes(folder)) updateSettings({ folders: [...settings().folders, folder] });
      toast(folder ? `Moved to “${folder}”` : 'Taken out of its folder');
      refresh();
    };
    const option = (label: string, on: boolean, ic: string, run: () => void) => {
      const b = h('button', { class: 'menu-item', type: 'button', 'aria-current': on ? 'true' : undefined }, icon(ic), label, on ? h('span', { class: 'menu-tick' }, '✓') : null);
      b.onclick = run;
      list.append(b);
    };
    for (const f of folders) option(f, doc.folder === f, 'folder', () => put(f));
    option('No folder', !doc.folder, 'close', () => put(undefined));
    option('New folder…', false, 'plus', async () => {
      d.close();
      const name = await askFolderName('New folder', '', 'Create');
      if (name) put(name);
    });
  }

  // ----- cards -----

  function coverUrl(d: DocMeta): string | null {
    if (!(d.cover instanceof Blob)) return null;
    let url = coverUrls.get(d.id);
    if (!url) coverUrls.set(d.id, (url = URL.createObjectURL(d.cover)));
    return url;
  }

  /** The first page as a small picture (or the title's first letter for older documents). */
  function coverOf(d: DocMeta): HTMLElement {
    const url = coverUrl(d);
    if (url) return h('div', { class: 'card-cover has-image', 'aria-hidden': 'true' }, h('img', { src: url, alt: '', loading: 'lazy' }));
    return h('div', { class: 'card-cover', 'aria-hidden': 'true' }, d.title.slice(0, 1).toUpperCase());
  }

  /** A small card in the "Continue reading" row. */
  function resumeCard(d: DocMeta): HTMLElement {
    const pct = Math.round(d.progress * 100);
    const b = h('button', { class: 'continue-card', type: 'button', 'aria-label': `Continue reading ${d.title}, ${pct}% read` },
      coverOf(d),
      h('span', { class: 'continue-text' },
        h('strong', {}, d.title),
        h('small', {}, `${pct}% read · ${relativeTime(d.lastOpenedAt).replace(/^Opened /, '')}`),
        h('span', { class: 'progress thin' }, h('span', { class: 'progress-fill', style: `width:${pct}%` })),
      ),
    );
    b.onclick = () => (location.hash = `#/read/${d.id}`);
    return b;
  }

  /** Preparing needs a voice: asks for one first when none is chosen yet. */
  async function withVoice(fn: () => void) {
    if (!settings().builtinVoice) {
      const id = await voiceSetupDialog();
      if (!id) return;
    }
    fn();
  }

  function card(d: DocMeta): HTMLElement {
    const pct = Math.round(d.progress * 100);
    const moreBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `More options for ${d.title}` }, icon('more'));
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      menu(moreBtn, [
        { label: 'Rename', icon: icon('edit'), action: () => rename(d) },
        { label: 'Move to folder…', icon: icon('folder'), action: () => moveToFolder(d) },
        { label: 'Prepare audio now', icon: icon('voice'), action: () => withVoice(() => preparer.start(d.id)) },
        { label: 'Prepare this one first', icon: icon('voice'), action: () => withVoice(() => { preparer.first(d.id); toast(`“${d.title}” goes to the front of the queue.`, 3000); }) },
        { label: 'Delete prepared audio', icon: icon('trash'), action: () => clearAudio(d) },
        { label: 'Read the text again', icon: icon('refresh'), action: async () => {
          if (d.ocrPages > 0) {
            const ok = await confirmDialog('Read the scanned pages again?', `“${d.title}” has ${d.ocrPages} scanned page${d.ocrPages === 1 ? '' : 's'}. Recognising them again can take a long time (about 5–20 seconds a page) and needs this screen to stay open. The audio already prepared is kept.`, 'Read again');
            if (!ok) return;
          }
          redo(d);
        } },
        ...(d.url ? [{ label: 'Open the web page', icon: icon('globe'), action: () => { window.open(d.url, '_blank', 'noopener'); } }] : []),
        { label: 'Delete', icon: icon('trash'), danger: true, action: () => remove(d) },
      ]);
    };
    const open = () => (location.hash = `#/read/${d.id}`);
    const prepEl = h('div', { class: 'prep', 'data-doc': d.id });
    prepEls.set(d.id, prepEl);
    renderPrep(prepEl, d.id);
    return h('article', {
      class: 'card', role: 'listitem', tabindex: 0,
      onclick: open,
      onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter' && e.target === e.currentTarget) open(); },
    },
      coverOf(d),
      h('div', { class: 'card-body' },
        h('div', { class: 'card-head' }, h('h3', { class: 'card-title' }, d.title), moreBtn),
        h('div', { class: 'card-meta' },
          `${d.pageCount} page${d.pageCount === 1 ? '' : 's'}`,
          sourceOf(d) !== 'pdf' ? h('span', { class: 'badge kind' }, KIND_LABEL[sourceOf(d)]) : null,
          d.ocrPages > 0 ? h('span', { class: 'badge' }, 'OCR') : null,
          d.folder ? h('span', { class: 'badge folder' }, icon('folder'), d.folder) : null,
        ),
        h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Reading progress' },
          h('div', { class: 'progress-fill', style: `width:${pct}%` }),
        ),
        h('div', { class: 'card-foot' }, h('span', {}, `${pct}% read`), h('span', {}, relativeTime(d.lastOpenedAt))),
        prepEl,
      ),
    );
  }

  async function clearAudio(d: DocMeta) {
    const ok = await confirmDialog('Delete prepared audio?', `The stored speech for “${d.title}” will be removed to free space. The document itself stays.`, 'Delete audio', true);
    if (!ok) return;
    preparer.forget(d.id);
    await deleteAudio(d.id);
    toast('Prepared audio deleted');
    refresh();
  }

  async function rename(d: DocMeta) {
    const name = await promptDialog('Rename document', d.title);
    if (name && name !== d.title) {
      await updateDoc(d.id, { title: name });
      refresh();
    }
  }

  async function remove(d: DocMeta) {
    const ok = await confirmDialog('Delete document?', `“${d.title}” and everything saved with it will be removed from this tablet. This cannot be undone.`, 'Delete', true);
    if (ok) {
      preparer.forget(d.id);
      await deleteDoc(d.id);
      toast('Document deleted');
      refresh();
    }
  }

  /** Shows the progress panel; returns callbacks for the extractor. */
  function progressPanel(title: string, batch = '') {
    status.hidden = false;
    const head = h('div', { class: 'import-batch', hidden: !batch }, batch);
    const msg = h('div', { class: 'import-msg' }, title);
    const note = h('div', { class: 'import-note', hidden: true });
    const bar = h('div', { class: 'progress-fill', style: 'width:0%' });
    const control = new AbortController();
    const cancel = h('button', { class: 'btn small', type: 'button', hidden: true }, 'Stop');
    cancel.onclick = () => { cancel.disabled = true; cancel.textContent = 'Stopping…'; control.abort(); };
    status.replaceChildren(head, msg, h('div', { class: 'progress big' }, bar), note, cancel);
    let awake: WakeLockSentinel | null = null;
    const stayAwake = async () => {
      // Recognising scanned pages takes long and only runs while the screen is on.
      if (isApp) KeepAwake.keepAwake().catch(() => {});
      else if ('wakeLock' in navigator) awake = await navigator.wakeLock.request('screen').catch(() => null);
    };
    return {
      signal: control.signal,
      /** The panel is finished with: the screen may sleep again. */
      done: () => {
        if (isApp) KeepAwake.allowSleep().catch(() => {});
        awake?.release().catch(() => {});
        awake = null;
      },
      onProgress: (p: ExtractProgress) => {
        msg.textContent = p.message;
        const frac = (p.page - 1 + (p.phase === 'ocr' ? (p.pageProgress ?? 0) : 1)) / p.total;
        bar.style.width = `${Math.round(frac * 100)}%`;
      },
      onOcrNeeded: (n: number) => {
        note.hidden = false;
        note.textContent = `${n === 1 ? 'One page is a picture' : `${n} pages are pictures`} without text that can be selected. ReadAloud is recognising the text (OCR). This is slower — roughly 5–20 seconds per page. The screen stays on while this runs; please stay on this screen.`;
        cancel.hidden = false;
        void stayAwake();
      },
      /** For work without steps to count (fetching a page): the bar moves to show something is happening. */
      busy: () => { bar.style.width = '100%'; bar.classList.add('busy'); },
    };
  }

  async function redo(d: DocMeta) {
    addBtn.disabled = true;
    const ui = progressPanel(`Re-reading “${d.title}”…`);
    try {
      await reextract(d.id, ui.onProgress, ui.onOcrNeeded, true, ui.signal);
      // Sentence numbering may have changed. In the app, audio for sentences that
      // say the same is kept; the web version starts again.
      if (!isApp) {
        preparer.forget(d.id);
        await deleteAudio(d.id);
      }
      toast(`Text of “${d.title}” extracted again.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') toast(`Stopped. “${d.title}” keeps its earlier text.`, 5000);
      else {
        console.error(err);
        toast(`Could not re-read “${d.title}”.`, 6000);
      }
    }
    ui.done();
    status.hidden = true;
    addBtn.disabled = false;
    refresh();
  }

  // ----- adding documents -----

  type Panel = ReturnType<typeof progressPanel>;
  interface Job { name: string; run(ui: Panel): Promise<ImportOutcome> }
  interface Done { name: string; outcome?: ImportOutcome; problem?: string }

  function problemOf(err: unknown): string {
    if (err instanceof SourceError) return err.message;
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (/password/i.test(msg)) return 'It is password-protected.';
    if (name === 'QuotaExceededError' || /quota|no space|ENOSPC/i.test(msg)) return 'The tablet’s storage is full. Free some space and try again.';
    if (name === 'RangeError' || /allocation|out of memory|Array buffer/i.test(msg)) return 'It is too large for this tablet to open in one go.';
    if (/InvalidPDF|Invalid PDF|damaged|corrupt/i.test(msg)) return 'The file is damaged or is not really a PDF.';
    return 'It could not be read.';
  }

  /** One thing after another, so two imports never run at the same time (a share can arrive while files are being added). */
  let queue: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  }

  /** Does the jobs with the progress panel, then says what happened. `open`: go straight into the document when there is exactly one. */
  function runJobs(jobs: Job[], refused: Done[] = [], open = false): Promise<Done[]> {
    return inTurn(async () => {
      const done: Done[] = [...refused];
      addBtn.disabled = true;
      for (const [i, job] of jobs.entries()) {
        const ui = progressPanel(`Opening “${job.name}”…`, jobs.length > 1 ? `Document ${i + 1} of ${jobs.length}` : '');
        let stopped = false;
        try {
          const outcome = await job.run(ui);
          done.push({ name: job.name, outcome });
          // Prepare the audio in the background with the chosen natural voice.
          if (outcome.kind === 'added' && settings().autoPrepare && settings().builtinVoice) preparer.start(outcome.meta.id);
        } catch (err) {
          stopped = err instanceof DOMException && err.name === 'AbortError';
          if (!stopped) console.error(err);
          done.push({ name: job.name, problem: stopped ? 'Stopped before the end, so it was not added.' : problemOf(err) });
        } finally {
          ui.done();
        }
        await refresh();
        if (stopped) break;
      }
      status.hidden = true;
      addBtn.disabled = false;
      report(done, open);
      return done;
    });
  }

  function report(done: Done[], open: boolean) {
    if (done.length === 0) return;
    const added = done.filter((d) => d.outcome && d.outcome.kind !== 'duplicate');
    const known = done.filter((d) => d.outcome?.kind === 'duplicate');
    const failed = done.filter((d) => d.problem);
    const preparing = added.some((d) => d.outcome?.kind === 'added') && settings().autoPrepare && !!settings().builtinVoice;
    const only = done.length === 1 ? done[0] : null;

    if (only?.outcome) {
      const { kind, meta } = only.outcome;
      if (open) location.hash = `#/read/${meta.id}`;
      if (kind === 'duplicate') toast(`“${meta.title}” is already in your library.`);
      else if (kind === 'empty') toast(`Added “${meta.title}”, but no readable text was found in it.`, 6000);
      else {
        toast(`Added “${meta.title}”${meta.ocrPages ? ` (${meta.ocrPages} page(s) read with OCR)` : ''}.`);
        if (preparing) toast('Preparing the audio in the background. Keep ReadAloud open (ideally plugged in); you can read meanwhile.', 7000);
      }
      return;
    }
    if (only?.problem) {
      // A reason worth reading stays on screen until it is dismissed.
      const d = openDialog(h('div', {},
        h('h2', {}, 'This could not be added'),
        h('p', {}, only.problem.startsWith('“') ? only.problem : `“${only.name}”: ${only.problem}`),
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => d.close() }, 'OK'))));
      return;
    }

    const lines: string[] = [];
    if (added.length) lines.push(`${added.length} document${added.length === 1 ? '' : 's'} added.`);
    if (known.length) lines.push(`${known.length} ${known.length === 1 ? 'was' : 'were'} already in your library.`);
    if (failed.length === 0) {
      toast(lines.join(' ') + (preparing ? ' Their audio is being prepared in the background.' : ''), 6000);
      return;
    }
    const d = openDialog(h('div', {},
      h('h2', {}, added.length ? `${added.length} of ${done.length} added` : 'Nothing could be added'),
      lines.length ? h('p', {}, lines.join(' ')) : null,
      h('p', {}, `${failed.length === 1 ? 'One file' : `${failed.length} files`} could not be added:`),
      h('ul', { class: 'import-problems' }, ...failed.map((f) => h('li', {}, h('strong', {}, f.name), h('span', {}, f.problem!.replace(/^“[^”]*” /, ''))))),
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => d.close() }, 'OK'))));
    d.classList.add('wide');
  }

  const scanName = () => `Scan ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  /** Files chosen, dropped or received from another app. */
  async function handleFiles(files: File[], open = false) {
    if (files.length === 0) return;
    const kinds: FileKind[] = [];
    for (const f of files) {
      const k = kindOfFile(f);
      kinds.push(k === 'unknown' ? await sniffKind(f) : k);
    }
    const of = (...want: FileKind[]) => files.filter((_, i) => want.includes(kinds[i]));
    const docs = of('pdf', 'docx', 'epub', 'text', 'html');
    const pictures = of('picture');
    // A backup file chosen here is restored.
    const backup = of('backup')[0];
    if (backup && docs.length === 0 && pictures.length === 0) {
      await restoreFromFile(backup, refresh);
      return;
    }
    // Pictures on their own: they are pages to be put in order and named first.
    if (pictures.length > 0 && docs.length === 0) {
      addScan(pictures, open);
      return;
    }
    const refused: Done[] = files.flatMap((f, i) => (kinds[i] === 'old' || kinds[i] === 'unknown' ? [{ name: f.name, problem: whyNot(kinds[i], f.name) }] : []));
    // A backup chosen together with documents is not restored by accident.
    if (backup) refused.push({ name: backup.name, problem: 'This is a ReadAloud backup. Add it on its own to restore it.' });
    const jobs: Job[] = docs.map((f) => ({ name: f.name, run: (ui) => importFile(f, ui.onProgress, ui.onOcrNeeded, ui.signal) }));
    if (pictures.length) jobs.push({ name: scanName(), run: (ui) => importPictures(pictures, scanName(), ui.onProgress, ui.onOcrNeeded, ui.signal) });
    await runJobs(jobs, refused, open);
  }

  async function addPasted(text = '', title = '', open = true) {
    const got = await pasteDialog(text, title);
    if (!got) return;
    await runJobs([{ name: got.title || 'Pasted text', run: () => importText(got.text, got.title) }], [], open);
  }

  async function addFromWeb(address = '', open = true) {
    const url = address ? cleanUrl(address) : await webDialog();
    if (!url) return;
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* as typed */ }
    await runJobs([{
      name: host,
      run: (ui) => {
        ui.busy();
        ui.onProgress({ phase: 'text', page: 1, total: 1, message: `Fetching the page from ${host}…` });
        return importFromWeb(url, ui.onProgress, ui.onOcrNeeded);
      },
    }], [], open);
  }

  async function addScan(pictures: File[] = [], open = true) {
    const got = await scanDialog(pictures);
    if (!got) return;
    await runJobs([{ name: got.title, run: (ui) => importPictures(got.pictures, got.title, ui.onProgress, ui.onOcrNeeded, ui.signal) }], [], open);
  }

  /** Something another app handed over with "Open with ReadAloud" or "Share", or that was dropped onto the app. */
  function received(item: Incoming) {
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (item.failed > 0) toast(item.failed === 1 ? 'A file from the other app could not be read.' : `${item.failed} files from the other app could not be read.`, 6000);
    if (item.files.length > 0) {
      handleFiles(item.files, item.open);
      return;
    }
    const text = item.text?.trim() ?? '';
    if (!text) return;
    // A browser shares a page as its address (sometimes with the title in front): fetch the article.
    const url = cleanUrl(text);
    const around = url ? text.replace(/https?:\/\/\S+/i, '').trim() : text;
    if (url && around.length <= 200) addFromWeb(url, item.open);
    else runJobs([{ name: item.subject?.trim() || 'Shared text', run: () => importText(text, item.subject) }], [], item.open);
  }

  fileInput.onchange = () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    handleFiles(files);
  };

  await refresh();
  setIncomingConsumer(received);
  maybeShowTour(all.length);
}

/** What the file chooser offers. Text files are named in several ways by tablets, hence "text/*". */
const ACCEPT = [
  '.pdf', '.docx', '.epub', '.txt', '.md', '.html', '.htm',
  'application/pdf', 'application/epub+zip', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/*',
].join(',');

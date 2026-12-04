import { deleteDoc, listDocs, updateDoc } from '../db';
import { importPdf, reextract } from '../importer';
import type { ExtractProgress } from '../extract';
import type { DocMeta } from '../types';
import { confirmDialog, menu, openDialog, promptDialog } from './dialogs';
import { h, icon, relativeTime, toast } from './dom';
import { isApp } from '../platform';
import { preparer, formatEta, type PrepStatus } from '../tts/preparer';
import { findVoice } from '../tts/builtin';
import { deleteAudio } from '../db';
import { settings, updateSettings, type LibSort } from '../settings';
import { continueReading, folderCounts, folderName, inFilter, searchDocs, sortDocs, type FolderFilter } from '../library';
import { voiceSetupDialog } from './voice-setup';
import { openPrepSettings } from './prep-settings';
import { openStorage, restoreFromFile } from './storage';
import { lastBackup } from '../backup';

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
    case 'done':
      text = `🔊 Audio ready${voice ? ` (${voice})` : ''}: plays instantly`;
      break;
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
  el.replaceChildren(h('div', { class: 'prep-row' }, h('span', { class: 'prep-text' }, text), action), bar ?? '');
}

export async function renderLibrary(root: HTMLElement) {
  const fileInput = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, hidden: true });
  const addBtn = h('button', { class: 'btn primary big', type: 'button' }, icon('plus'), 'Add PDF');
  addBtn.onclick = () => fileInput.click();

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
      prepBtn,
      storageBtn,
      isApp ? null : h('a', {
        class: 'btn get-app', href: 'https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk',
        title: 'Download the Android app (instant reading with your tablet’s voices)',
      }, 'Get the Android app'),
      addBtn,
      fileInput,
    ),
    h('main', { class: 'library' }, status, tools, chips, resume, heading, grid),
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
          h('p', {}, 'Tap “Add PDF” to choose a document from your tablet. It is stored only on this device.'),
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

  function card(d: DocMeta): HTMLElement {
    const pct = Math.round(d.progress * 100);
    const moreBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `More options for ${d.title}` }, icon('more'));
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      menu(moreBtn, [
        { label: 'Rename', icon: icon('edit'), action: () => rename(d) },
        { label: 'Move to folder…', icon: icon('folder'), action: () => moveToFolder(d) },
        { label: 'Prepare audio now', icon: icon('voice'), action: () => preparer.start(d.id) },
        { label: 'Delete prepared audio', icon: icon('trash'), action: () => clearAudio(d) },
        { label: 'Redo text extraction', icon: icon('refresh'), action: () => redo(d) },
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
  function progressPanel(title: string) {
    status.hidden = false;
    const msg = h('div', { class: 'import-msg' }, title);
    const note = h('div', { class: 'import-note', hidden: true });
    const bar = h('div', { class: 'progress-fill', style: 'width:0%' });
    status.replaceChildren(msg, h('div', { class: 'progress big' }, bar), note);
    return {
      onProgress: (p: ExtractProgress) => {
        msg.textContent = p.message;
        const frac = (p.page - 1 + (p.phase === 'ocr' ? (p.pageProgress ?? 0) : 1)) / p.total;
        bar.style.width = `${Math.round(frac * 100)}%`;
      },
      onOcrNeeded: (n: number) => {
        note.hidden = false;
        note.textContent = `This PDF has ${n} scanned page${n === 1 ? '' : 's'} without a text layer. ReadAloud is recognising the text (OCR). This is slower — roughly 5–20 seconds per page. Please keep this screen open.`;
      },
    };
  }

  async function redo(d: DocMeta) {
    addBtn.disabled = true;
    const ui = progressPanel(`Re-reading “${d.title}”…`);
    try {
      await reextract(d.id, ui.onProgress, ui.onOcrNeeded);
      // Sentence numbering may have changed: prepared audio no longer matches.
      preparer.forget(d.id);
      await deleteAudio(d.id);
      toast(`Text of “${d.title}” extracted again.`);
    } catch (err) {
      console.error(err);
      toast(`Could not re-read “${d.title}”.`, 6000);
    }
    status.hidden = true;
    addBtn.disabled = false;
    refresh();
  }

  async function handleFiles(files: File[]) {
    const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    // A backup file dropped here is restored.
    const backup = files.find((f) => /\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed');
    if (backup && pdfs.length === 0) {
      await restoreFromFile(backup, refresh);
      return;
    }
    if (pdfs.length === 0) {
      toast('Please choose a PDF file.');
      return;
    }
    addBtn.disabled = true;
    for (const f of pdfs) {
      const ui = progressPanel(`Opening “${f.name}”…`);
      try {
        const out = await importPdf(f, ui.onProgress, ui.onOcrNeeded);
        if (out.kind === 'duplicate') toast(`“${out.meta.title}” is already in your library.`);
        else if (out.kind === 'empty') toast(`Added “${out.meta.title}”, but no readable text was found in it.`, 6000);
        else {
          toast(`Added “${out.meta.title}”${out.meta.ocrPages ? ` (${out.meta.ocrPages} page(s) read with OCR)` : ''}.`);
          // Prepare the audio in the background with the chosen natural voice.
          if (settings().autoPrepare && settings().builtinVoice) {
            preparer.start(out.meta.id);
            toast('Preparing the audio in the background. Keep ReadAloud open (ideally plugged in); you can read meanwhile.', 7000);
          }
        }
      } catch (err) {
        console.error(err);
        const reason = err instanceof Error && /password/i.test(err.message) ? ' It is password-protected.' : '';
        toast(`Could not open “${f.name}”.${reason}`, 6000);
      }
      await refresh();
    }
    status.hidden = true;
    addBtn.disabled = false;
  }

  fileInput.onchange = () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    handleFiles(files);
  };
  root.ondragover = (e) => e.preventDefault();
  root.ondrop = (e) => {
    e.preventDefault();
    handleFiles(Array.from(e.dataTransfer?.files ?? []));
  };

  await refresh();
}

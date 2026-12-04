// "Storage and backup": make a backup file, bring one back, and see what
// takes up space on the tablet.
import { BackupError, createBackup, lastBackup, noteBackupSaved, openBackup, restoreBackup, type OpenedBackup, type RestoreResult } from '../backup';
import { audioUsage, deleteAudio, listDocs } from '../db';
import { saveBlob, shareSaved, type SavedFile } from '../files';
import { daysAgo, formatBytes } from '../library';
import { isApp } from '../platform';
import { settings } from '../settings';
import { Prep } from '../tts/native-plugin';
import { preparer } from '../tts/preparer';
import { alertDialog, confirmDialog, openDialog } from './dialogs';
import { h, icon, toast } from './dom';
import { openSheet } from './sheet';

const ZIP = 'application/zip';
let busy = false;

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function progressBox(): { el: HTMLElement; set: (fraction: number, label: string) => void } {
  const label = h('div', { class: 'import-msg' });
  const fill = h('div', { class: 'progress-fill', style: 'width:0%' });
  const el = h('div', { class: 'store-progress', role: 'status', 'aria-live': 'polite' }, label, h('div', { class: 'progress big' }, fill));
  return { el, set: (f, text) => { label.textContent = text; fill.style.width = `${Math.round(Math.min(1, Math.max(0, f)) * 100)}%`; } };
}

function sayWhy(e: unknown, doing: string): string {
  if (e instanceof BackupError) return e.message;
  const m = e instanceof Error ? e.message : String(e);
  if (/quota|space|ENOSPC|storage/i.test(m)) return `There is not enough free space on the tablet to ${doing}.`;
  return `Could not ${doing}. ${m}`.trim();
}

/** Asks what to do with an opened backup. Resolves to null when cancelled. */
function confirmRestore(b: OpenedBackup, libraryEmpty: boolean): Promise<{ settings: boolean } | null> {
  return new Promise((resolve) => {
    let answer: { settings: boolean } | null = null;
    const when = b.manifest.createdAt ? new Date(b.manifest.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : 'an unknown date';
    const lines: HTMLElement[] = [h('p', {}, `This backup was made on ${when} and holds ${plural(b.manifest.documents.length, 'document')}.`)];
    const list = h('ul', { class: 'plain-list' });
    if (b.fresh.length) list.append(h('li', {}, `${plural(b.fresh.length, 'document')} ${b.fresh.length === 1 ? 'is' : 'are'} not on this tablet and will be added, with ${b.fresh.length === 1 ? 'its' : 'their'} highlights, notes and bookmarks.`));
    if (b.known.length) list.append(h('li', {}, `${plural(b.known.length, 'document')} ${b.known.length === 1 ? 'is' : 'are'} already here. Highlights, notes and bookmarks from the backup are added to ${b.known.length === 1 ? 'it' : 'them'}, and the later reading position is kept.`));
    list.append(h('li', {}, 'Nothing that is on this tablet now is removed.'));
    lines.push(list);
    const useSettings = h('input', { type: 'checkbox', class: 'switch', checked: libraryEmpty, 'aria-label': 'Also use the settings from the backup' });
    if (b.hasSettings) {
      lines.push(h('label', { class: 'toggle-row' },
        h('span', {}, 'Also use the settings from the backup', h('small', {}, 'Voice, colours, reading comfort, folders and the pronunciation list. They replace the settings on this tablet.')),
        useSettings));
    }
    const ok = h('button', { class: 'btn primary', type: 'button' }, 'Restore');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const d = openDialog(h('div', { class: 'restore-confirm' }, h('h2', {}, 'Restore this backup?'), ...lines, h('div', { class: 'dialog-actions' }, cancel, ok)));
    d.classList.add('wide');
    ok.onclick = () => { answer = { settings: b.hasSettings && useSettings.checked }; d.close(); };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(answer));
  });
}

function showResult(r: RestoreResult, onChange: () => void) {
  const lines: HTMLElement[] = [];
  if (r.added.length) lines.push(h('li', {}, `${plural(r.added.length, 'document')} added.`));
  if (r.updated) lines.push(h('li', {}, `${plural(r.updated, 'document')} you already had ${r.updated === 1 ? 'was' : 'were'} brought up to date.`));
  if (r.marks) lines.push(h('li', {}, `${plural(r.marks, 'highlight, drawing or note', 'highlights, drawings and notes')} brought back.`));
  if (r.settings) lines.push(h('li', {}, 'Your settings were restored.'));
  if (!r.added.length && !r.updated && !r.marks && !r.failed.length) lines.push(h('li', {}, 'Everything in this backup was already on this tablet.'));
  if (r.failed.length) {
    lines.push(h('li', { class: 'warn' }, `${plural(r.failed.length, 'document')} could not be restored because that part of the file is damaged: ${r.failed.map((t) => `“${t}”`).join(', ')}.`));
  }
  const done = h('button', { class: 'btn primary', type: 'button' }, 'Done');
  const actions = h('div', { class: 'dialog-actions' });
  const body = h('div', {}, h('h2', {}, r.failed.length && !r.added.length && !r.updated ? 'The backup could not be restored' : 'Backup restored'), h('ul', { class: 'plain-list' }, ...lines));
  if (r.added.length) {
    body.append(h('p', { class: 'hint' }, 'Prepared audio is not part of a backup. It is made again when you tap “Prepare audio” on a document.'));
    if (settings().builtinVoice) {
      const prep = h('button', { class: 'btn', type: 'button' }, r.added.length === 1 ? 'Prepare its audio now' : `Prepare audio for all ${r.added.length}`);
      prep.onclick = () => {
        for (const id of r.added) preparer.start(id);
        toast('Preparing the audio in the background.', 5000);
        d.close();
      };
      actions.append(prep);
    }
  }
  actions.append(done);
  body.append(actions);
  const d = openDialog(body);
  done.onclick = () => d.close();
  d.addEventListener('close', onChange);
}

/** Restores from a chosen file: checks it, asks, restores, reports. Returns false if nothing was restored. */
export async function restoreFromFile(file: Blob, onChange: () => void, show?: (fraction: number, label: string) => void): Promise<boolean> {
  if (busy) return false;
  busy = true;
  try {
    show?.(0, 'Looking at the backup file…');
    let opened: OpenedBackup;
    try {
      opened = await openBackup(file);
    } catch (e) {
      await alertDialog('This file cannot be restored', sayWhy(e, 'read this file'));
      return false;
    }
    const choice = await confirmRestore(opened, (await listDocs()).length === 0);
    if (!choice) return false;
    const result = await restoreBackup(opened, choice, (f, title) => {
      if (show) show(f, title ? `Restoring “${title}”…` : 'Finishing…');
      else if (title) toast(`Restoring “${title}”…`, 60_000, 'restore');
    });
    if (!show) toast('', 1, 'restore');
    showResult(result, onChange);
    return true;
  } catch (e) {
    console.error(e);
    await alertDialog('The backup could not be restored', sayWhy(e, 'restore the backup'));
    return false;
  } finally {
    busy = false;
  }
}

interface Usage {
  docs: { id: string; title: string; pdf: number; audio: number }[];
  pdf: number;
  audio: number;
  /** app: the voice files; website: unknown */
  voices: number | null;
  /** app: free space on the tablet */
  free: number | null;
  /** website: everything the site keeps on this device */
  total: number | null;
}

async function measure(): Promise<Usage> {
  const docs = await listDocs();
  let audio = new Map<string, number>();
  let voices: number | null = null;
  let free: number | null = null;
  let total: number | null = null;
  if (isApp) {
    try {
      const u = await Prep.usage();
      audio = new Map(Object.entries(u.docs));
      voices = u.voices;
      free = u.free;
    } catch (e) {
      console.warn('[storage] usage unavailable', e);
    }
  } else {
    audio = await audioUsage();
    try {
      total = (await navigator.storage?.estimate?.())?.usage ?? null;
    } catch { /* not available */ }
  }
  const rows = docs.map((d) => ({ id: d.id, title: d.title, pdf: d.size, audio: audio.get(d.id) ?? 0 }))
    .sort((a, b) => b.pdf + b.audio - (a.pdf + a.audio));
  return { docs: rows, pdf: rows.reduce((n, r) => n + r.pdf, 0), audio: rows.reduce((n, r) => n + r.audio, 0), voices, free, total };
}

/** Opens the "Storage and backup" panel. `onChange` is called when the library's contents changed. */
export function openStorage(onChange: () => void) {
  // ----- backup -----
  const last = h('p', { class: 'store-last' }, ' ');
  const backupBtn = h('button', { class: 'btn primary', type: 'button' }, icon('download'), 'Back up now');
  const restoreBtn = h('button', { class: 'btn', type: 'button' }, icon('refresh'), 'Restore from a backup file');
  const picker = h('input', { type: 'file', accept: '.zip,application/zip,application/x-zip-compressed,application/octet-stream', hidden: true, 'aria-label': 'Backup file' });
  const work = progressBox();
  work.el.hidden = true;
  const outcome = h('div', { class: 'store-outcome', hidden: true, role: 'status', 'aria-live': 'polite' });
  const backup = h('section', { class: 'store-backup' },
    h('h3', {}, 'Backup'),
    h('p', {}, 'A backup is one file with your documents, where you were in each of them, your bookmarks, highlights and notes, your folders and your settings. With it you get everything back on a new tablet, or after this one is lost or reset.'),
    last,
    h('div', { class: 'store-actions' }, backupBtn, restoreBtn, picker),
    work.el,
    outcome,
    h('p', { class: 'hint' }, 'Prepared audio is not included: it is very large and can be made again. A backup contains your documents, so keep it only where those documents are allowed to be.'),
  );

  async function showLast() {
    const [info, docs] = await Promise.all([lastBackup(), listDocs()]);
    backupBtn.disabled = busy || docs.length === 0;
    if (docs.length === 0) last.textContent = 'There is nothing to back up yet.';
    else if (!info) last.textContent = 'No backup has been made on this tablet yet.';
    else last.textContent = `Last backup: ${daysAgo(info.at)} (${plural(info.documents, 'document')}).`;
    last.classList.toggle('nudge', docs.length > 0 && (!info || Date.now() - info.at > 30 * 86_400_000));
  }

  function setBusy(on: boolean) {
    busy = on;
    backupBtn.disabled = on;
    restoreBtn.disabled = on;
    work.el.hidden = !on;
  }

  backupBtn.onclick = async () => {
    if (busy) return;
    setBusy(true);
    outcome.hidden = true;
    try {
      work.set(0, 'Packing your documents…');
      const share = isApp ? 0.5 : 1;
      const { blob, fileName, manifest } = await createBackup((f) => work.set(f * share, 'Packing your documents…'));
      const saved = await saveBlob(blob, fileName, ZIP, (f) => work.set(share + f * (1 - share), 'Saving the backup file…'));
      await noteBackupSaved(manifest);
      showSaved(saved, blob.size, manifest.documents.length);
    } catch (e) {
      console.error(e);
      outcome.hidden = false;
      outcome.className = 'store-outcome warn';
      outcome.replaceChildren(h('strong', {}, 'The backup was not made.'), h('p', {}, sayWhy(e, 'save the backup')));
    }
    setBusy(false);
    showLast();
  };

  function showSaved(saved: SavedFile, size: number, count: number) {
    outcome.hidden = false;
    outcome.className = 'store-outcome ok';
    const where = isApp ? saved.location : `${saved.location} (your browser may ask where to put it)`;
    outcome.replaceChildren(
      h('strong', {}, `Backup made: ${plural(count, 'document')}, ${formatBytes(size)}.`),
      h('p', {}, `It is saved as “${saved.name}” in ${where}.`),
      h('p', {}, 'That copy sits on this tablet. To be safe if the tablet is lost, also put a copy somewhere else your documents are allowed to be.'),
    );
    if (isApp && saved.uri) {
      const send = h('button', { class: 'btn small', type: 'button' }, icon('share'), 'Send a copy…');
      send.onclick = () => shareSaved(saved, ZIP, 'ReadAloud backup').catch((e) => toast(sayWhy(e, 'open the share menu'), 6000));
      outcome.append(send);
    }
  }

  restoreBtn.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file || busy) return;
    outcome.hidden = true;
    backupBtn.disabled = true;
    restoreBtn.disabled = true;
    work.el.hidden = false;
    await restoreFromFile(file, () => { onChange(); showLast(); showUsage(); }, (f, label) => work.set(f, label));
    setBusy(false);
    showLast();
    showUsage();
  };

  // ----- space -----
  const totals = h('dl', { class: 'store-totals' }, h('dt', {}, 'Working it out…'));
  const rows = h('div', { class: 'store-docs', role: 'list' });
  const clearAll = h('button', { class: 'btn', type: 'button', hidden: true }, icon('trash'), 'Delete all prepared audio');
  const space = h('section', { class: 'store-space' },
    h('h3', {}, 'Space used on this tablet'),
    totals,
    rows,
    clearAll,
    h('p', { class: 'hint' }, 'Deleting prepared audio frees the most space. The documents, highlights and notes stay, and the audio can be prepared again whenever you like.'),
  );

  let version = 0;
  async function showUsage() {
    const mine = ++version;
    const u = await measure();
    if (mine !== version) return;
    const line = (name: string, value: string) => [h('dt', {}, name), h('dd', {}, value)];
    totals.replaceChildren(
      ...line(`Documents (${u.docs.length})`, formatBytes(u.pdf)),
      ...line('Prepared audio', formatBytes(u.audio)),
      ...(u.voices !== null ? line('Voices', formatBytes(u.voices)) : []),
      ...(u.total !== null ? line('Everything ReadAloud keeps here, with voices', formatBytes(u.total)) : []),
      ...(u.free !== null ? line('Free on the tablet', formatBytes(u.free)) : []),
    );
    rows.replaceChildren();
    for (const r of u.docs) {
      const del = r.audio > 0 ? h('button', { class: 'btn small', type: 'button', 'aria-label': `Delete the prepared audio of ${r.title}` }, 'Delete audio') : null;
      if (del) {
        del.onclick = async () => {
          const ok = await confirmDialog('Delete prepared audio?', `The stored speech for “${r.title}” (${formatBytes(r.audio)}) will be removed to free space. The document itself stays.`, 'Delete audio', true);
          if (!ok) return;
          await preparer.forget(r.id);
          await deleteAudio(r.id);
          toast('Prepared audio deleted');
          onChange();
          showUsage();
        };
      }
      rows.append(h('div', { class: 'store-doc', role: 'listitem' },
        h('div', { class: 'store-doc-text' },
          h('strong', {}, r.title),
          h('small', {}, `Document ${formatBytes(r.pdf)}${r.audio > 0 ? ` · audio ${formatBytes(r.audio)}` : ' · no prepared audio'}`)),
        del));
    }
    clearAll.hidden = u.audio <= 0;
    clearAll.onclick = async () => {
      const withAudio = u.docs.filter((r) => r.audio > 0);
      const ok = await confirmDialog('Delete all prepared audio?', `The stored speech of ${plural(withAudio.length, 'document')} (${formatBytes(u.audio)}) will be removed to free space. The documents, highlights and notes stay.`, 'Delete all audio', true);
      if (!ok) return;
      for (const r of withAudio) {
        await preparer.forget(r.id);
        await deleteAudio(r.id);
      }
      toast('All prepared audio deleted');
      onChange();
      showUsage();
    };
  }

  openSheet('Storage and backup', h('div', { class: 'settings storage' }, backup, space), () => { version++; });
  showLast();
  showUsage();
}

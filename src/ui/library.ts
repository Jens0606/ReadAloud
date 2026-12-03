import { deleteDoc, listDocs, updateDoc } from '../db';
import { importPdf, reextract } from '../importer';
import type { ExtractProgress } from '../extract';
import type { DocMeta } from '../types';
import { confirmDialog, menu, promptDialog } from './dialogs';
import { h, icon, relativeTime, toast } from './dom';
import { isApp } from '../platform';
import { preparer, formatEta, type PrepStatus } from '../tts/preparer';
import { findVoice } from '../tts/builtin';
import { deleteAudio } from '../db';
import { settings } from '../settings';
import { voiceSetupDialog } from './voice-setup';
import { openPrepSettings } from './prep-settings';

let activeGrid: HTMLElement | null = null;
preparer.addEventListener('status', (e) => {
  const st = (e as CustomEvent<PrepStatus>).detail;
  const el = activeGrid?.querySelector<HTMLElement>(`.prep[data-doc="${st.docId}"]`);
  if (el) renderPrep(el, st.docId, st);
});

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
  const coverUrls: string[] = [];
  const grid = h('div', { class: 'grid', role: 'list' });
  const status = h('div', { class: 'import-status', hidden: true, role: 'status', 'aria-live': 'polite' });

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('h1', { class: 'brand' }, icon('book'), 'ReadAloud'),
      h('div', { class: 'spacer' }),
      prepBtn,
      isApp ? null : h('a', {
        class: 'btn', href: 'https://github.com/Jens0606/ReadAloud/releases/latest/download/ReadAloud.apk',
        title: 'Download the Android app (instant reading with your tablet’s voices)',
      }, 'Get the Android app'),
      addBtn,
      fileInput,
    ),
    h('main', { class: 'library' }, status, grid),
  );

  async function refresh() {
    const docs = await listDocs();
    grid.replaceChildren();
    coverUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    activeGrid = grid;
    if (docs.length === 0) {
      grid.append(
        h('div', { class: 'empty' },
          icon('book'),
          h('h2', {}, 'Your library is empty'),
          h('p', {}, 'Tap “Add PDF” to choose a document from your tablet. It is stored only on this device.'),
        ),
      );
      return;
    }
    for (const d of docs) grid.append(card(d));
  }

  /** The first page as a small picture (or the title's first letter for older documents). */
  function coverOf(d: DocMeta): HTMLElement {
    if (d.cover instanceof Blob) {
      const url = URL.createObjectURL(d.cover);
      coverUrls.push(url);
      return h('div', { class: 'card-cover has-image', 'aria-hidden': 'true' }, h('img', { src: url, alt: '', loading: 'lazy' }));
    }
    return h('div', { class: 'card-cover', 'aria-hidden': 'true' }, d.title.slice(0, 1).toUpperCase());
  }

  function card(d: DocMeta): HTMLElement {
    const pct = Math.round(d.progress * 100);
    const moreBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `More options for ${d.title}` }, icon('more'));
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      menu(moreBtn, [
        { label: 'Rename', icon: icon('edit'), action: () => rename(d) },
        { label: 'Prepare audio now', icon: icon('voice'), action: () => preparer.start(d.id) },
        { label: 'Delete prepared audio', icon: icon('trash'), action: () => clearAudio(d) },
        { label: 'Redo text extraction', icon: icon('refresh'), action: () => redo(d) },
        { label: 'Delete', icon: icon('trash'), danger: true, action: () => remove(d) },
      ]);
    };
    const open = () => (location.hash = `#/read/${d.id}`);
    const prepEl = h('div', { class: 'prep', 'data-doc': d.id });
    renderPrep(prepEl, d.id);
    return h('article', {
      class: 'card', role: 'listitem', tabindex: 0,
      onclick: open,
      onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') open(); },
    },
      coverOf(d),
      h('div', { class: 'card-body' },
        h('div', { class: 'card-head' }, h('h3', { class: 'card-title' }, d.title), moreBtn),
        h('div', { class: 'card-meta' },
          `${d.pageCount} page${d.pageCount === 1 ? '' : 's'}`,
          d.ocrPages > 0 ? h('span', { class: 'badge' }, 'OCR') : null,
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

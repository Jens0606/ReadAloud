// Side panel listing the document's highlights and notes, with export.
import { colorOf } from '../annotations';
import type { Annotation } from '../types';
import { h, icon } from './dom';

interface Options {
  onJump(a: Annotation): void;
  onEditNote(a: Annotation): void;
  onDelete(a: Annotation): void;
  onExportPdf(mode: 'save' | 'share'): void;
  onExportNotes(mode: 'save' | 'share'): void;
  onClose(): void;
}

export class NotesPanel {
  readonly el: HTMLElement;
  private listEl: HTMLElement;
  private countEl: HTMLElement;
  private actions: HTMLElement;

  constructor(private o: Options) {
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close notes' }, icon('close'));
    close.onclick = () => o.onClose();
    this.countEl = h('span', { class: 'notes-count' });
    this.listEl = h('div', { class: 'notes-list' });

    const pair = (label: string, hint: string, fn: (mode: 'save' | 'share') => void) => {
      const save = h('button', { class: 'btn primary', type: 'button', title: hint }, icon('download'), label);
      const share = h('button', { class: 'icon-btn outlined', type: 'button', 'aria-label': `Share: ${label}`, title: 'Share…' }, icon('share'));
      save.onclick = () => fn('save');
      share.onclick = () => fn('share');
      return h('div', { class: 'notes-pair' }, save, share);
    };
    this.actions = h('div', { class: 'notes-actions' },
      pair('PDF with highlights', 'Save a copy of the PDF that shows your highlights and notes', o.onExportPdf),
      pair('Notes as text', 'Save your highlights and notes as a text (Markdown) file', o.onExportNotes),
    );

    this.el = h('aside', { class: 'notes', 'aria-label': 'Notes and highlights' },
      h('div', { class: 'notes-head' }, h('h2', {}, 'Notes ', this.countEl), close),
      this.actions,
      this.listEl,
    );
  }

  render(list: Annotation[]) {
    this.countEl.textContent = list.length ? `(${list.length})` : '';
    this.actions.hidden = list.length === 0;
    if (list.length === 0) {
      this.listEl.replaceChildren(h('div', { class: 'notes-empty' },
        icon('highlighter'),
        h('p', {}, h('strong', {}, 'No highlights yet')),
        h('p', {}, 'Tap a sentence, or press and hold to select words, then pick a colour.'),
        h('p', {}, 'With the S Pen, just drag across the words.'),
      ));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const a of list) {
      const edit = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': a.comment ? 'Edit note' : 'Add note' }, icon('note'));
      const del = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': 'Remove highlight' }, icon('trash'));
      edit.onclick = (e) => { e.stopPropagation(); this.o.onEditNote(a); };
      del.onclick = (e) => { e.stopPropagation(); this.o.onDelete(a); };
      const item = h('article', {
        class: 'note', tabindex: 0, role: 'button', style: `--c:${colorOf(a.color).css}`,
        'aria-label': `Highlight on page ${a.page}: ${a.quote.slice(0, 80)}`,
      },
        h('div', { class: 'note-body' },
          h('div', { class: 'note-quote' }, a.quote),
          a.comment.trim() ? h('div', { class: 'note-comment' }, a.comment.trim()) : null,
          h('div', { class: 'note-meta' }, `Page ${a.page}`),
        ),
        h('div', { class: 'note-tools' }, edit, del),
      );
      item.onclick = () => this.o.onJump(a);
      item.onkeydown = (e) => { if (e.key === 'Enter') this.o.onJump(a); };
      frag.append(item);
    }
    this.listEl.replaceChildren(frag);
  }
}

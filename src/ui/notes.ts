// Side panel listing the document's highlights and notes, with export.
import { KIND_LABEL } from '../annotations';
import { colorLabel, shownColor } from '../colors';
import { kindOf, type Annotation } from '../types';
import { h, icon } from './dom';

interface Options {
  onJump(a: Annotation): void;
  onEditNote(a: Annotation): void;
  onDelete(...a: Annotation[]): void;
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
      pair('PDF with my marks', 'Save a copy of the PDF that shows your highlights, drawings and notes', o.onExportPdf),
      pair('Notes as text', 'Save your highlights and notes as a text (Markdown) file', o.onExportNotes),
    );

    this.el = h('aside', { class: 'notes', 'aria-label': 'Notes and highlights' },
      h('div', { class: 'notes-head' }, h('h2', {}, 'Notes ', this.countEl), close),
      this.actions,
      this.listEl,
    );
  }

  render(list: Annotation[]) {
    // Pen strokes are shown as one entry per page, not one per stroke.
    const drawings = new Map<number, Annotation[]>();
    for (const a of list) if (kindOf(a) === 'ink') drawings.set(a.page, [...(drawings.get(a.page) ?? []), a]);
    const entries = list.length - [...drawings.values()].reduce((n, d) => n + d.length - 1, 0);
    this.countEl.textContent = entries ? `(${entries})` : '';
    this.actions.hidden = list.length === 0;
    if (list.length === 0) {
      this.listEl.replaceChildren(h('div', { class: 'notes-empty' },
        icon('highlighter'),
        h('p', {}, h('strong', {}, 'No marks yet')),
        h('p', {}, 'Pick the highlighter in the tool panel, then drag the S Pen across the words.'),
        h('p', {}, 'Or tap a sentence and pick a colour.'),
      ));
      return;
    }
    const frag = document.createDocumentFragment();
    const shown = new Set<number>();
    for (const a of list) {
      const kind = kindOf(a);
      if (kind === 'ink') {
        if (shown.has(a.page)) continue;
        shown.add(a.page);
        const strokes = drawings.get(a.page)!;
        frag.append(this.item(a, {
          color: a.color, label: `Drawing on page ${a.page}`,
          body: [h('div', { class: 'note-quote note-kind' }, icon('pen'), `Drawing (${strokes.length} pen stroke${strokes.length === 1 ? '' : 's'})`)],
          remove: strokes, removeLabel: 'Remove this drawing',
        }));
        continue;
      }
      if (kind === 'note') {
        frag.append(this.item(a, {
          color: shownColor('highlight', a.color), label: `Sticky note on page ${a.page}`,
          body: [h('div', { class: 'note-quote note-kind' }, icon('sticky'), 'Sticky note'), a.comment.trim() ? h('div', { class: 'note-comment' }, a.comment.trim()) : null],
          remove: [a], removeLabel: 'Remove this sticky note', edit: true,
        }));
        continue;
      }
      const quote = h('div', { class: `note-quote k-${kind}` }, a.quote);
      if (kind !== 'highlight') quote.style.textDecorationColor = shownColor(kind, a.color);
      frag.append(this.item(a, {
        color: shownColor(kind, a.color), label: `${KIND_LABEL[kind]} on page ${a.page}: ${a.quote.slice(0, 80)}`,
        body: [quote, a.comment.trim() ? h('div', { class: 'note-comment' }, a.comment.trim()) : null],
        meta: kind === 'highlight' ? colorLabel(a.color) : `${colorLabel(a.color, false)} ${KIND_LABEL[kind].toLowerCase()}`,
        remove: [a], removeLabel: `Remove this ${KIND_LABEL[kind].toLowerCase()}`, edit: true,
      }));
    }
    this.listEl.replaceChildren(frag);
  }

  private item(a: Annotation, x: { color: string; label: string; body: (HTMLElement | null)[]; meta?: string; remove: Annotation[]; removeLabel: string; edit?: boolean }): HTMLElement {
    const tools = h('div', { class: 'note-tools' });
    if (x.edit) {
      const edit = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': a.comment ? 'Edit note' : 'Add note' }, icon('note'));
      edit.onclick = (e) => { e.stopPropagation(); this.o.onEditNote(a); };
      tools.append(edit);
    }
    const del = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': x.removeLabel }, icon('trash'));
    del.onclick = (e) => { e.stopPropagation(); this.o.onDelete(...x.remove); };
    tools.append(del);
    const item = h('article', { class: 'note', tabindex: 0, role: 'button', style: `--c:${x.color}`, 'aria-label': x.label },
      h('div', { class: 'note-body' }, ...x.body, h('div', { class: 'note-meta' }, `Page ${a.page}${x.meta ? ' · ' + x.meta : ''}`)),
      tools,
    );
    item.onclick = () => this.o.onJump(a);
    item.onkeydown = (e) => { if (e.key === 'Enter') this.o.onJump(a); };
    return item;
  }
}

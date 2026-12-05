// Side panel listing the document's highlights and notes: search and filter
// them, name the colours, and export (PDF with the marks, or a summary).
import { KIND_LABEL } from '../annotations';
import { colorLabel, shownColor } from '../colors';
import { colourGroups, filterNotes, isFiltering, meaningOf, NO_FILTER, type KindFilter, type NotesFilter } from '../notes-filter';
import { settings } from '../settings';
import { kindOf, type Annotation } from '../types';
import { h, icon } from './dom';
import { openMeanings } from './meanings';
import { summaryDialog, type SummaryChoice } from './summary-dialog';

interface Options {
  onJump(a: Annotation): void;
  onEditNote(a: Annotation): void;
  onDelete(...a: Annotation[]): void;
  onExportPdf(mode: 'save' | 'share'): void;
  /** false for documents that are not PDFs: there is no PDF to put the marks on */
  pdf?: boolean;
  /** `list` are the marks the summary is about. */
  onSummary(choice: SummaryChoice, list: Annotation[]): void;
  onClose(): void;
}

const KINDS: { id: KindFilter; label: string }[] = [
  { id: 'all', label: 'All marks' },
  { id: 'written', label: 'With my notes' },
  { id: 'highlight', label: 'Highlights' },
  { id: 'underline', label: 'Underlined' },
  { id: 'strike', label: 'Crossed out' },
  { id: 'note', label: 'Sticky notes' },
  { id: 'ink', label: 'Drawings' },
];

export class NotesPanel {
  readonly el: HTMLElement;
  private listEl: HTMLElement;
  private countEl: HTMLElement;
  private actions: HTMLElement;
  private filterEl: HTMLElement;
  private search: HTMLInputElement;
  private clearBtn: HTMLButtonElement;
  private kindSel: HTMLSelectElement;
  private chipsEl: HTMLElement;
  private shownEl: HTMLElement;
  private all: Annotation[] = [];
  private filter: NotesFilter = { ...NO_FILTER };

  constructor(private o: Options) {
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close notes' }, icon('close'));
    close.onclick = () => o.onClose();
    this.countEl = h('span', { class: 'notes-count' });
    this.listEl = h('div', { class: 'notes-list' });

    const save = h('button', { class: 'btn primary', type: 'button', title: 'Save a copy of the PDF that shows your highlights, drawings and notes' }, icon('download'), 'PDF with my marks');
    const share = h('button', { class: 'icon-btn outlined', type: 'button', 'aria-label': 'Share: PDF with my marks', title: 'Share…' }, icon('share'));
    save.onclick = () => o.onExportPdf('save');
    share.onclick = () => o.onExportPdf('share');
    const summary = h('button', { class: 'btn notes-summary', type: 'button', title: 'Your highlights and notes in one file: Word, PDF or plain text' }, icon('contents'), 'Summary as Word or PDF…');
    summary.onclick = () => this.askSummary();
    this.actions = h('div', { class: 'notes-actions' }, o.pdf === false ? null : h('div', { class: 'notes-pair' }, save, share), h('div', { class: 'notes-pair' }, summary));
    if (o.pdf === false) summary.classList.add('primary');

    this.search = h('input', {
      type: 'search', class: 'text-input notes-search', placeholder: 'Search notes', 'aria-label': 'Search your notes',
      enterkeyhint: 'search', autocomplete: 'off',
    });
    this.search.oninput = () => { this.filter.query = this.search.value; this.draw(); };
    this.search.onkeydown = (e) => { if (e.key === 'Enter') this.search.blur(); };
    this.clearBtn = h('button', { class: 'icon-btn small notes-clear', type: 'button', 'aria-label': 'Clear the search', hidden: true }, icon('close'));
    this.clearBtn.onclick = () => { this.search.value = ''; this.filter.query = ''; this.draw(); };
    this.kindSel = h('select', { class: 'select notes-kind', 'aria-label': 'Which marks to show' },
      ...KINDS.map((k) => h('option', { value: k.id }, k.label)));
    this.kindSel.onchange = () => { this.filter.kind = this.kindSel.value as KindFilter; this.draw(); };
    this.chipsEl = h('div', { class: 'notes-chips', role: 'group', 'aria-label': 'Show by colour' });
    this.shownEl = h('div', { class: 'notes-shown', 'aria-live': 'polite' });
    this.filterEl = h('div', { class: 'notes-filter' },
      h('div', { class: 'notes-filter-row' }, h('div', { class: 'notes-search-wrap' }, icon('search'), this.search, this.clearBtn), this.kindSel),
      this.chipsEl,
      this.shownEl,
    );

    this.el = h('aside', { class: 'notes', 'aria-label': 'Notes and highlights' },
      h('div', { class: 'notes-head' }, h('h2', {}, 'Notes ', this.countEl), close),
      this.actions,
      this.filterEl,
      this.listEl,
    );
  }

  /** Shows these marks (the filter stays as it is). */
  render(list: Annotation[]) {
    this.all = list;
    this.draw();
  }

  /** Draws again, e.g. after the colours were given other meanings. */
  refresh() {
    this.draw();
  }

  /** The marks the list shows now. */
  get shown(): Annotation[] {
    return filterNotes(this.all, this.filter, settings().colorMeanings);
  }

  private resetFilter() {
    this.filter = { ...NO_FILTER };
    this.search.value = '';
    this.kindSel.value = 'all';
    this.draw();
  }

  private async askSummary() {
    const marks = (l: Annotation[]) => l.filter((a) => kindOf(a) !== 'ink').length;
    const filtering = isFiltering(this.filter);
    const shown = this.shown;
    const choice = await summaryDialog({ total: marks(this.all), shown: marks(shown), filtering });
    if (choice) this.o.onSummary(choice, choice.onlyShown ? shown : this.all);
  }

  private async nameColours() {
    const used = colourGroups(this.all).map((g) => ({ key: g.key, color: g.color, name: g.name }));
    if (await openMeanings(used)) this.draw();
  }

  private drawChips(meanings: Record<string, string>) {
    const groups = colourGroups(this.all, meanings);
    // A colour that is no longer used cannot stay chosen.
    this.filter.colors = this.filter.colors.filter((c) => groups.some((g) => g.key === c));
    const chips = groups.map((g) => {
      const on = this.filter.colors.includes(g.key);
      const b = h('button', {
        class: 'chip colour-chip', type: 'button', 'aria-pressed': String(on),
        'aria-label': `${g.meaning ? `${g.meaning} (${g.name})` : g.name}: ${g.count} ${g.count === 1 ? 'mark' : 'marks'}`,
        title: g.meaning ? `${g.name} = ${g.meaning}` : g.name,
      }, h('span', { class: 'colour-dot', style: `--c:${g.color}` }), h('span', { class: 'chip-label' }, g.meaning || g.name), h('span', { class: 'chip-count' }, String(g.count)));
      b.onclick = () => {
        this.filter.colors = on ? this.filter.colors.filter((c) => c !== g.key) : [...this.filter.colors, g.key];
        this.draw();
      };
      return b;
    });
    const name = h('button', { class: 'chip add notes-meanings', type: 'button', title: 'Give each colour a meaning, such as “Important”' },
      icon('edit'), groups.some((g) => g.meaning) ? 'Colour meanings' : 'Name the colours');
    name.onclick = () => this.nameColours();
    this.chipsEl.replaceChildren(...chips, name);
    this.chipsEl.hidden = groups.length === 0;
  }

  private draw() {
    const all = this.all;
    const meanings = settings().colorMeanings;
    // Pen strokes are shown as one entry per page, not one per stroke.
    const entriesOf = (list: Annotation[]) => {
      const pages = new Set<number>();
      let n = 0;
      for (const a of list) {
        if (kindOf(a) !== 'ink') n++;
        else if (!pages.has(a.page)) { pages.add(a.page); n++; }
      }
      return n;
    };
    const total = entriesOf(all);
    this.countEl.textContent = total ? `(${total})` : '';
    this.actions.hidden = all.length === 0;
    this.filterEl.hidden = all.length === 0;
    if (all.length === 0) {
      this.filter = { ...NO_FILTER };
      this.search.value = '';
      this.kindSel.value = 'all';
      this.listEl.replaceChildren(h('div', { class: 'notes-empty' },
        icon('highlighter'),
        h('p', {}, h('strong', {}, 'No marks yet')),
        h('p', {}, 'Pick the highlighter in the tool panel, then drag the S Pen across the words.'),
        h('p', {}, 'Or tap a sentence and pick a colour.'),
      ));
      return;
    }
    this.drawChips(meanings);
    this.clearBtn.hidden = this.filter.query === '';
    const filtering = isFiltering(this.filter);
    const list = filtering ? filterNotes(all, this.filter, meanings) : all;
    if (filtering) {
      const showAll = h('button', { class: 'link-btn', type: 'button' }, 'Show all');
      showAll.onclick = () => this.resetFilter();
      this.shownEl.replaceChildren(`Showing ${entriesOf(list)} of ${total}`, showAll);
    } else this.shownEl.replaceChildren();
    this.shownEl.hidden = !filtering;

    if (list.length === 0) {
      this.listEl.replaceChildren(h('div', { class: 'notes-empty small' },
        h('p', {}, h('strong', {}, 'Nothing found')),
        h('p', {}, this.filter.query.trim()
          ? `None of your marks has “${this.filter.query.trim()}” in its text or note${this.filter.kind !== 'all' || this.filter.colors.length ? ' with what is chosen above' : ''}.`
          : 'None of your marks fits what is chosen above.'),
      ));
      return;
    }
    const drawings = new Map<number, Annotation[]>();
    for (const a of list) if (kindOf(a) === 'ink') drawings.set(a.page, [...(drawings.get(a.page) ?? []), a]);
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
      const meaning = meaningOf(a.color, meanings);
      if (kind === 'note') {
        frag.append(this.item(a, {
          color: shownColor('highlight', a.color), label: `Sticky note on page ${a.page}`,
          body: [h('div', { class: 'note-quote note-kind' }, icon('sticky'), 'Sticky note'), a.comment.trim() ? h('div', { class: 'note-comment' }, a.comment.trim()) : null],
          meta: meaning,
          remove: [a], removeLabel: 'Remove this sticky note', edit: true,
        }));
        continue;
      }
      const quote = h('div', { class: `note-quote k-${kind}` }, a.quote);
      if (kind !== 'highlight') quote.style.textDecorationColor = shownColor(kind, a.color);
      const look = kind === 'highlight' ? colorLabel(a.color) : `${colorLabel(a.color, false)} ${KIND_LABEL[kind].toLowerCase()}`;
      frag.append(this.item(a, {
        color: shownColor(kind, a.color), label: `${meaning ? meaning + ': ' : ''}${KIND_LABEL[kind]} on page ${a.page}: ${a.quote.slice(0, 80)}`,
        body: [quote, a.comment.trim() ? h('div', { class: 'note-comment' }, a.comment.trim()) : null],
        meta: meaning || look,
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

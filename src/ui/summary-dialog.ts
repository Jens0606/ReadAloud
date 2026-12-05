// Asks how the summary of notes should be made: Word, PDF or plain text,
// in page order or grouped by colour.
import type { Arrange, SummaryFormat } from '../notes-summary';
import { settings, updateSettings } from '../settings';
import { openDialog } from './dialogs';
import { h, icon } from './dom';

export interface SummaryChoice {
  format: SummaryFormat;
  arrange: Arrange;
  /** only the marks the notes list shows now (a search or filter is on) */
  onlyShown: boolean;
  mode: 'save' | 'share';
}

const FORMATS: { id: SummaryFormat; label: string; hint: string }[] = [
  { id: 'docx', label: 'Word', hint: 'Opens in Word or Google Docs, where you can go on writing in it.' },
  { id: 'pdf', label: 'PDF', hint: 'Looks the same everywhere. Good for printing or sending.' },
  { id: 'text', label: 'Plain text', hint: 'A simple text file that any app can open.' },
];
const ORDERS: { id: Arrange; label: string; hint: string }[] = [
  { id: 'page', label: 'By page', hint: 'From the first page to the last, as you read it.' },
  { id: 'colour', label: 'By colour', hint: 'Everything in one colour together, under what the colour means.' },
];

/** `shown` of `total` marks are in the notes list right now. */
export function summaryDialog(info: { total: number; shown: number; filtering: boolean }): Promise<SummaryChoice | null> {
  return new Promise((resolve) => {
    let result: SummaryChoice | null = null;
    let format = settings().summaryFormat;
    let arrange = settings().summaryArrange;

    const group = <T extends string>(label: string, items: { id: T; label: string; hint: string }[], get: () => T, set: (v: T) => void) => {
      const hint = h('p', { class: 'hint' });
      const buttons = items.map((it) => {
        const b = h('button', { class: 'chip', type: 'button', 'data-id': it.id }, it.label);
        b.onclick = () => { set(it.id); show(); };
        return b;
      });
      const show = () => {
        buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === get())));
        hint.textContent = items.find((it) => it.id === get())!.hint;
      };
      show();
      return h('div', { class: 'summary-group' }, h('h3', {}, label), h('div', { class: 'look-seg', role: 'group', 'aria-label': label }, ...buttons), hint);
    };

    const only = h('input', { type: 'checkbox', class: 'switch', 'aria-label': 'Only the marks shown now' });
    only.checked = info.filtering;
    const onlyRow = info.filtering && info.shown < info.total
      ? h('label', { class: 'toggle-row' },
        h('span', {}, h('strong', {}, `Only the ${info.shown} shown now`), h('small', {}, `Off: all ${info.total} marks of this document.`)), only)
      : null;

    const save = h('button', { class: 'btn primary', type: 'button' }, icon('download'), 'Save');
    const share = h('button', { class: 'btn', type: 'button' }, icon('share'), 'Share…');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const d = openDialog(h('div', { class: 'summary-dialog' },
      h('h2', {}, 'Summary of your notes'),
      h('p', {}, 'Everything you marked in this document, with your notes, in one file.'),
      group('Kind of file', FORMATS, () => format, (v) => (format = v)),
      group('Order', ORDERS, () => arrange, (v) => (arrange = v)),
      onlyRow ?? '',
      h('div', { class: 'dialog-actions' }, cancel, share, save)));
    const done = (mode: 'save' | 'share') => {
      updateSettings({ summaryFormat: format, summaryArrange: arrange });
      result = { format, arrange, onlyShown: !!onlyRow && only.checked, mode };
      d.close();
    };
    save.onclick = () => done('save');
    share.onclick = () => done('share');
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
  });
}

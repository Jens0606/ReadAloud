// "What each colour means": the reader gives marking colours a meaning
// (yellow = Important). Meanings apply to every document.
import { colorLabel, hexOf, INK_COLORS, QUICK_HIGHLIGHT, shownColor } from '../colors';
import { MEANING_MAX, settings, updateSettings } from '../settings';
import { openDialog } from './dialogs';
import { h } from './dom';

export interface NamedColour {
  /** the colour as stored, "#rrggbb" */
  key: string;
  /** the colour as it looks on the page */
  color: string;
  /** "Yellow" */
  name: string;
}

const IDEAS = ['Important', 'Question', 'Follow up', 'Definition', 'Disagree', 'Good quote'];

/** How a colour that is not used in this document is shown: strong colours as ink, the rest as a highlighter. */
function plain(key: string): NamedColour {
  const ink = INK_COLORS.some((c) => c.css === key);
  return { key, color: shownColor(ink ? 'underline' : 'highlight', key), name: colorLabel(key, !ink) };
}

/** A small legend ("● Important ● Follow up") for the colours among `keys` that have a meaning. */
export function legend(colours: { key: string; color: string }[]): HTMLElement | null {
  const meanings = settings().colorMeanings;
  const named = colours.filter((c) => meanings[hexOf(c.key)]);
  if (named.length === 0) return null;
  return h('div', { class: 'colour-legend' },
    ...named.map((c) => h('span', { class: 'colour-legend-item' }, h('span', { class: 'colour-dot', style: `--c:${c.color}` }), meanings[hexOf(c.key)])));
}

/**
 * Opens the dialog. `used` are the colours of the marks in the open document
 * (shown first). Resolves true when something was changed.
 */
export function openMeanings(used: NamedColour[] = []): Promise<boolean> {
  return new Promise((resolve) => {
    const before = settings().colorMeanings;
    const rows: NamedColour[] = [];
    const add = (c: NamedColour) => { if (!rows.some((r) => r.key === c.key)) rows.push(c); };
    used.forEach(add);
    Object.keys(before).forEach((key) => add(plain(key)));
    QUICK_HIGHLIGHT.forEach((c) => add(plain(c.css)));

    const inputs = new Map<string, HTMLInputElement>();
    const list = h('div', { class: 'meaning-list' });
    rows.forEach((c, i) => {
      const input = h('input', {
        type: 'text', class: 'text-input', maxlength: MEANING_MAX, value: before[c.key] ?? '',
        placeholder: i < used.length || before[c.key] ? `e.g. ${IDEAS[i % IDEAS.length]}` : 'No meaning',
        'aria-label': `What ${c.name} means`, enterkeyhint: 'next', autocomplete: 'off',
      });
      inputs.set(c.key, input);
      list.append(h('label', { class: 'meaning-row' },
        h('span', { class: 'colour-dot big', style: `--c:${c.color}` }),
        h('span', { class: 'meaning-name' }, c.name),
        input));
    });

    let changed = false;
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const form = h('form', { method: 'dialog', class: 'meanings' },
      h('h2', {}, 'What each colour means'),
      h('p', {}, 'Give a colour a meaning, for example yellow for “Important” and green for “Follow up”. The meaning is shown in your notes, where you pick a colour, and in the summary. It is the same in all your documents.'),
      list,
      h('p', { class: 'hint' }, 'Leave a box empty for a colour without a meaning.'),
      h('div', { class: 'dialog-actions' }, cancel, save));
    const d = openDialog(form);
    d.classList.add('wide');
    form.onsubmit = (e) => {
      e.preventDefault();
      const next: Record<string, string> = { ...before };
      for (const [key, input] of inputs) {
        const text = input.value.replace(/\s+/g, ' ').trim().slice(0, MEANING_MAX).trim();
        if (text) next[key] = text;
        else delete next[key];
      }
      changed = JSON.stringify(next) !== JSON.stringify(before);
      if (changed) updateSettings({ colorMeanings: next });
      d.close();
    };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(changed));
  });
}

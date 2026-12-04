// Pronunciation fixes: a word or name the voice gets wrong, and how it should
// sound. They are kept in the settings and used in every document.
import { settings, updateSettings } from '../settings';
import type { Fix } from '../spoken';
import { h, icon, toast } from './dom';

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

export function findFix(word: string): Fix | undefined {
  return settings().fixes.find((f) => same(f.from, word));
}

function saveFix(from: string, to: string, replaces?: string) {
  const rest = settings().fixes.filter((f) => !same(f.from, from) && !(replaces !== undefined && same(f.from, replaces)));
  updateSettings({ fixes: [...rest, { from, to }].sort((a, b) => a.from.localeCompare(b.from)) });
}

function removeFix(from: string) {
  updateSettings({ fixes: settings().fixes.filter((f) => !same(f.from, from)) });
}

/**
 * Asks how a word should sound. Resolves with what happened: 'saved',
 * 'removed', or null when the dialog was closed without a change.
 */
export function pronounceDialog(word: string): Promise<'saved' | 'removed' | null> {
  return new Promise((resolve) => {
    let result: 'saved' | 'removed' | null = null;
    const have = word ? findFix(word) : undefined;
    const from = h('input', { type: 'text', class: 'text-input', value: have?.from ?? word, 'aria-label': 'Word or name as it is written', autocapitalize: 'off', spellcheck: 'false' });
    const to = h('input', { type: 'text', class: 'text-input', value: have?.to ?? '', 'aria-label': 'How it should sound', placeholder: 'Type it the way it is said', autocapitalize: 'off', spellcheck: 'false' });
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const remove = have ? h('button', { class: 'btn danger', type: 'button' }, 'Remove') : null;
    const form = h('form', { method: 'dialog', class: 'say-form' },
      h('h2', {}, 'How should this sound?'),
      h('label', { class: 'field' }, h('span', {}, 'As it is written'), from),
      h('label', { class: 'field' }, h('span', {}, 'How the voice should say it'), to),
      h('p', { class: 'hint' }, 'Spell it the way it sounds, for example “win” for Nguyen, or “sarb” for SARB. It is used from now on, in every document. Your list is in ⚙ Settings.'),
      h('div', { class: 'dialog-actions' }, remove, cancel, save),
    );
    const d = h('dialog', { class: 'dialog wide' }, form);
    document.body.append(d);
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    cancel.onclick = () => d.close();
    if (remove) {
      remove.onclick = () => {
        removeFix(have!.from);
        result = 'removed';
        d.close();
      };
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      const a = from.value.replace(/\s+/g, ' ').trim();
      const b = to.value.replace(/\s+/g, ' ').trim();
      if (!a || !/[\p{L}\p{N}]/u.test(a)) return from.focus();
      if (!b || !/[\p{L}\p{N}]/u.test(b)) return to.focus();
      saveFix(a.slice(0, 80), b.slice(0, 120), have?.from);
      result = 'saved';
      d.close();
    };
    d.showModal();
    (word ? to : from).focus();
  });
}

/** The list of fixes for the settings sheet. */
export function fixesSection(): HTMLElement {
  const list = h('div', { class: 'fix-list' });
  const render = () => {
    const fixes = settings().fixes;
    list.replaceChildren(...fixes.map((f) => {
      const edit = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Change how “${f.from}” is said` }, icon('edit'));
      edit.onclick = async () => { if (await pronounceDialog(f.from)) render(); };
      const del = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove “${f.from}”` }, icon('trash'));
      del.onclick = () => {
        removeFix(f.from);
        render();
        toast(`“${f.from}” is read as written again.`, 3000);
      };
      return h('div', { class: 'fix-row' }, h('span', { class: 'fix-words' }, h('strong', {}, f.from), ' is said as ', h('strong', {}, f.to)), edit, del);
    }));
    if (fixes.length === 0) list.append(h('p', { class: 'hint' }, 'Nothing yet. Tap a word in the document, then “Pronounce”.'));
  };
  render();
  const add = h('button', { class: 'btn', type: 'button' }, 'Add a word');
  add.onclick = async () => { if (await pronounceDialog('')) render(); };
  return h('section', { class: 'fixes' },
    h('h3', {}, 'Pronunciation'),
    h('p', { class: 'hint' }, 'Words and names the voice gets wrong, and how they should sound.'),
    list,
    h('div', { class: 'row' }, add),
  );
}

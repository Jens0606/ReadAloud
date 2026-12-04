import { h } from './dom';

/** Shows `content` as a dialog in the middle of the screen; it is removed when closed. */
export function openDialog(content: HTMLElement): HTMLDialogElement {
  return open(content);
}

function open(content: HTMLElement): HTMLDialogElement {
  const d = h('dialog', { class: 'dialog' }, content);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}

export function confirmDialog(title: string, body: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const ok = h('button', { class: danger ? 'btn danger' : 'btn primary', type: 'button' }, okLabel);
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const d = open(h('div', {}, h('h2', {}, title), h('p', {}, body), h('div', { class: 'dialog-actions' }, cancel, ok)));
    ok.onclick = () => { result = true; d.close(); };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
  });
}

/** A message with a single OK button. */
export function alertDialog(title: string, body: string): Promise<void> {
  return new Promise((resolve) => {
    const ok = h('button', { class: 'btn primary', type: 'button' }, 'OK');
    const d = open(h('div', {}, h('h2', {}, title), h('p', {}, body), h('div', { class: 'dialog-actions' }, ok)));
    ok.onclick = () => d.close();
    d.addEventListener('close', () => resolve());
  });
}

export function promptDialog(title: string, value: string, okLabel = 'Save'): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('input', { type: 'text', class: 'text-input', value, 'aria-label': title });
    const ok = h('button', { class: 'btn primary', type: 'submit' }, okLabel);
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const form = h('form', { method: 'dialog' }, h('h2', {}, title), input, h('div', { class: 'dialog-actions' }, cancel, ok));
    const d = open(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (v) { result = v; d.close(); }
    };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
    input.focus();
    input.select();
  });
}

export function menu(anchor: HTMLElement, items: { label: string; icon?: Node; danger?: boolean; action: () => void }[]) {
  const content = h('div', { class: 'menu-list' });
  const d = open(content);
  d.classList.add('menu-dialog');
  const r = anchor.getBoundingClientRect();
  const width = 240;
  d.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width)) + 'px';
  d.style.top = Math.min(window.innerHeight - 200, r.bottom + 4) + 'px';
  for (const it of items) {
    content.append(
      h('button', {
        class: 'menu-item' + (it.danger ? ' danger' : ''),
        type: 'button',
        onclick: () => { d.close(); it.action(); },
      }, it.icon ?? '', it.label),
    );
  }
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
}

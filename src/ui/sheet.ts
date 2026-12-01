import { h, icon } from './dom';

/** A side drawer (landscape) / bottom sheet (portrait) dialog. */
export function openSheet(title: string, body: HTMLElement, onClose?: () => void): HTMLDialogElement {
  const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, icon('close'));
  const d = h('dialog', { class: 'sheet' },
    h('div', { class: 'sheet-head' }, h('h2', {}, title), close),
    h('div', { class: 'sheet-body' }, body),
  );
  close.onclick = () => d.close();
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => { d.remove(); onClose?.(); });
  document.body.append(d);
  d.showModal();
  return d;
}

/** Small popover anchored above a button. */
export function openPopover(anchor: HTMLElement, body: HTMLElement): HTMLDialogElement {
  const d = h('dialog', { class: 'popover' }, body);
  document.body.append(d);
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  const r = anchor.getBoundingClientRect();
  const pw = d.offsetWidth, ph = d.offsetHeight;
  d.style.left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.left + r.width / 2 - pw / 2)) + 'px';
  d.style.top = Math.max(8, r.top - ph - 8) + 'px';
  return d;
}

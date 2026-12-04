// The search box that floats under the top bar: type, then step through
// the places found with the arrows.
import { h, icon } from './dom';

interface Options {
  onQuery(query: string): void;
  onStep(dir: 1 | -1): void;
  onList(): void;
  onClose(): void;
}

export class FindBar {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private count: HTMLElement;
  private prev: HTMLButtonElement;
  private next: HTMLButtonElement;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(o: Options) {
    this.input = h('input', {
      type: 'search', class: 'find-input', placeholder: 'Search this document', 'aria-label': 'Search this document',
      enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    });
    this.count = h('span', { class: 'find-count', 'aria-live': 'polite' });
    this.prev = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous place', disabled: true }, icon('up'));
    this.next = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next place', disabled: true }, icon('down'));
    const list = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'List all places found', title: 'List all places found' }, icon('contents'));
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close search' }, icon('close'));

    this.input.oninput = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => o.onQuery(this.input.value), 220);
    };
    this.input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.timer) {
          // Still waiting to search what was just typed: do it now.
          clearTimeout(this.timer);
          this.timer = null;
          o.onQuery(this.input.value);
        } else o.onStep(e.shiftKey ? -1 : 1);
        if (!e.shiftKey && !(e as KeyboardEvent & { isComposing?: boolean }).isComposing) this.input.blur();
      } else if (e.key === 'Escape') o.onClose();
    };
    this.prev.onclick = () => o.onStep(-1);
    this.next.onclick = () => o.onStep(1);
    list.onclick = () => o.onList();
    close.onclick = () => o.onClose();

    this.el = h('div', { class: 'find', role: 'search', hidden: true }, icon('search'), this.input, this.count, this.prev, this.next, list, close);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  get query(): string {
    return this.input.value;
  }

  open() {
    this.el.hidden = false;
    this.input.focus();
    this.input.select();
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.el.hidden = true;
    this.input.value = '';
    this.setCount(-1, 0, false);
  }

  /** `current` is the place being shown (0-based, -1: none). */
  setCount(current: number, total: number, more: boolean) {
    const searching = this.input.value.trim().length > 0;
    this.count.textContent = !searching ? '' : total === 0 ? 'Not found' : `${current + 1} of ${total}${more ? '+' : ''}`;
    this.count.classList.toggle('none', searching && total === 0);
    this.prev.disabled = this.next.disabled = total === 0;
  }
}

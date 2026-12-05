// The ways to add something to the library: files, pasted text, a web
// article, and photos of pages. Each dialog only gathers what is needed; the
// library does the adding and shows the progress.
import { cleanUrl } from '../sources/web';
import { isApp } from '../platform';
import { openDialog } from './dialogs';
import { h, icon, toast } from './dom';

export type AddChoice = 'files' | 'paste' | 'web' | 'scan';

/** "Add": what would you like to add? */
export function addMenu(): Promise<AddChoice | null> {
  return new Promise((resolve) => {
    let result: AddChoice | null = null;
    const row = (id: AddChoice, ic: string, title: string, hint: string) => {
      const b = h('button', { class: 'add-row', type: 'button', 'data-add': id },
        h('span', { class: 'add-icon' }, icon(ic)),
        h('span', { class: 'add-text' }, h('strong', {}, title), h('small', {}, hint)));
      b.onclick = () => { result = id; d.close(); };
      return b;
    };
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const d = openDialog(h('div', { class: 'add-menu' },
      h('h2', {}, 'Add to your library'),
      row('files', 'pages', 'Files from this tablet', 'PDF, Word (.docx), e-book (EPUB) or text. You can choose several at once.'),
      row('web', 'globe', 'Web article', 'Give the address of a page: its article is fetched without the menus and adverts.'),
      row('paste', 'clipboard', 'Paste text', 'Text you copied from an e-mail, a message or anywhere else.'),
      row('scan', 'camera', 'Scan pages', 'Photograph pages of a book or a letter, or choose pictures. The text is read from them.'),
      h('div', { class: 'dialog-actions' }, cancel)));
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
  });
}

async function clipboardText(): Promise<string | null> {
  try {
    const t = await navigator.clipboard.readText();
    return t.trim() ? t : null;
  } catch {
    return null;
  }
}

/** Text to make a document from, with an optional title. */
export function pasteDialog(initial = '', initialTitle = ''): Promise<{ text: string; title: string } | null> {
  return new Promise((resolve) => {
    let result: { text: string; title: string } | null = null;
    const title = h('input', { type: 'text', class: 'text-input paste-title', placeholder: 'Title (optional)', 'aria-label': 'Title (optional)', value: initialTitle, maxlength: 200 });
    const area = h('textarea', { class: 'text-input paste-area', placeholder: 'Press and hold here, then tap “Paste”', 'aria-label': 'The text', rows: 10 });
    area.value = initial;
    const count = h('small', { class: 'hint paste-count' });
    const ok = h('button', { class: 'btn primary', type: 'submit' }, 'Add');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const paste = h('button', { class: 'btn', type: 'button' }, icon('clipboard'), 'Paste');
    const sync = () => {
      const n = area.value.trim() ? area.value.trim().split(/\s+/).length : 0;
      count.textContent = n ? `${n.toLocaleString()} word${n === 1 ? '' : 's'}` : '';
      ok.disabled = n === 0;
    };
    paste.onclick = async () => {
      const t = await clipboardText();
      if (t === null) return toast('Nothing could be pasted. Press and hold in the box, then tap “Paste”.', 5000);
      area.value = area.value ? `${area.value.replace(/\s+$/, '')}\n\n${t}` : t;
      sync();
    };
    area.oninput = sync;
    const form = h('form', { method: 'dialog', class: 'paste-dialog' },
      h('h2', {}, 'Paste text'),
      h('p', { class: 'hint' }, 'The text becomes a document you can listen to, highlight and keep.'),
      title, area,
      h('div', { class: 'paste-foot' }, paste, count),
      h('div', { class: 'dialog-actions' }, cancel, ok));
    const d = openDialog(form);
    d.classList.add('wide');
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!area.value.trim()) return;
      result = { text: area.value, title: title.value.trim() };
      d.close();
    };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
    sync();
    area.focus();
  });
}

/** The address of a web page. */
export function webDialog(initial = ''): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('input', {
      type: 'url', class: 'text-input web-url', placeholder: 'https://…', 'aria-label': 'Web address', value: initial,
      inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, enterkeyhint: 'go',
    });
    const problem = h('p', { class: 'hint web-problem', hidden: true, role: 'alert' });
    const ok = h('button', { class: 'btn primary', type: 'submit' }, 'Fetch the article');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const paste = h('button', { class: 'btn', type: 'button' }, icon('clipboard'), 'Paste');
    paste.onclick = async () => {
      const t = await clipboardText();
      const url = t ? cleanUrl(t) : null;
      if (!url) return toast('There is no web address to paste. Copy the address of the page first.', 5000);
      input.value = url;
      problem.hidden = true;
    };
    // (the form does its own checking: "example.com/page" is fine here, and gets "https://" put in front)
    const form = h('form', { method: 'dialog', class: 'web-dialog', novalidate: true },
      h('h2', {}, 'Web article'),
      h('p', { class: 'hint' }, isApp
        ? 'Type or paste the address of the page. In your browser you can also tap Share and choose ReadAloud.'
        : 'Type or paste the address of the page. Browsers stop one website from reading another, so this works for few sites here; in the Android app it works for most.'),
      h('div', { class: 'web-row' }, input, paste),
      problem,
      h('div', { class: 'dialog-actions' }, cancel, ok));
    const d = openDialog(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      const url = cleanUrl(input.value);
      if (!url) {
        problem.hidden = false;
        problem.textContent = 'That does not look like a web address. It should look like https://www.example.com/article';
        return;
      }
      result = url;
      d.close();
    };
    input.oninput = () => { problem.hidden = true; };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => resolve(result));
    input.focus();
  });
}

/** Photos of pages, in order, and a name for the document they become. */
export function scanDialog(initial: File[] = []): Promise<{ pictures: File[]; title: string } | null> {
  return new Promise((resolve) => {
    let result: { pictures: File[]; title: string } | null = null;
    const pictures: { file: File; url: string }[] = [];
    const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, class: 'scan-camera' });
    const gallery = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, class: 'scan-gallery' });
    const take = h('button', { class: 'btn primary', type: 'button' }, icon('camera'), 'Take a photo');
    const choose = h('button', { class: 'btn', type: 'button' }, icon('image'), 'Choose pictures');
    const list = h('div', { class: 'scan-list', role: 'list', 'aria-label': 'Pages' });
    const today = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const title = h('input', { type: 'text', class: 'text-input scan-title', 'aria-label': 'Name of the document', value: `Scan ${today}`, maxlength: 200 });
    const ok = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'Read the text');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    const empty = h('p', { class: 'hint scan-empty' }, 'One photo per page, in reading order. Hold the tablet flat above the page, in good light, with the whole page in the picture.');

    const draw = () => {
      list.replaceChildren(...pictures.map((p, i) => {
        const remove = h('button', { class: 'icon-btn small scan-remove', type: 'button', 'aria-label': `Remove page ${i + 1}` }, icon('close'));
        remove.onclick = () => {
          URL.revokeObjectURL(p.url);
          pictures.splice(i, 1);
          draw();
        };
        const earlier = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': `Move page ${i + 1} earlier`, disabled: i === 0 }, icon('up'));
        earlier.onclick = () => {
          [pictures[i - 1], pictures[i]] = [pictures[i], pictures[i - 1]];
          draw();
        };
        return h('div', { class: 'scan-page', role: 'listitem' }, h('img', { src: p.url, alt: `Page ${i + 1}` }), h('span', { class: 'scan-n' }, String(i + 1)), earlier, remove);
      }));
      empty.hidden = pictures.length > 0;
      ok.disabled = pictures.length === 0;
      ok.textContent = pictures.length > 1 ? `Read the text of ${pictures.length} pages` : 'Read the text';
      take.replaceChildren(icon('camera'), pictures.length ? 'Take the next page' : 'Take a photo');
    };
    const add = (files: File[]) => {
      for (const file of files) pictures.push({ file, url: URL.createObjectURL(file) });
      draw();
    };
    camera.onchange = gallery.onchange = (e) => {
      const input = e.currentTarget as HTMLInputElement;
      add(Array.from(input.files ?? []));
      input.value = '';
    };
    take.onclick = () => camera.click();
    choose.onclick = () => gallery.click();

    const d = openDialog(h('div', { class: 'scan-dialog' },
      h('h2', {}, 'Scan pages'),
      empty, list,
      h('div', { class: 'scan-buttons' }, take, choose, camera, gallery),
      h('label', { class: 'scan-name' }, h('span', {}, 'Name'), title),
      h('div', { class: 'dialog-actions' }, cancel, ok)));
    d.classList.add('wide');
    ok.onclick = () => {
      result = { pictures: pictures.map((p) => p.file), title: title.value.trim() || `Scan ${today}` };
      d.close();
    };
    cancel.onclick = () => d.close();
    d.addEventListener('close', () => {
      pictures.forEach((p) => URL.revokeObjectURL(p.url));
      resolve(result);
    });
    add(initial);
  });
}

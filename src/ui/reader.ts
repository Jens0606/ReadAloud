import { getDoc, getText, updateDoc } from '../db';
import { h, icon } from './dom';

export async function renderReader(root: HTMLElement, id: string) {
  const [meta, text] = await Promise.all([getDoc(id), getText(id)]);
  if (!meta || !text) {
    root.replaceChildren(
      h('main', { class: 'empty' }, h('h2', {}, 'Document not found'), h('a', { href: '#/', class: 'btn' }, 'Back to library')),
    );
    return;
  }
  await updateDoc(id, { lastOpenedAt: Date.now() });

  const article = h('article', { class: 'reader-text', lang: 'en' });
  for (const p of text.pages) {
    const section = h('section', { class: 'page', 'data-page': p.page },
      h('div', { class: 'page-marker' }, `Page ${p.page}`, p.ocr ? h('span', { class: 'badge' }, 'OCR') : null),
    );
    if (p.paragraphs.length === 0) section.append(h('p', { class: 'muted' }, '(No text on this page)'));
    p.paragraphs.forEach((para, i) => section.append(h('p', { 'data-para': i }, para)));
    article.append(section);
  }

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('a', { href: '#/', class: 'icon-btn', 'aria-label': 'Back to library' }, icon('back')),
      h('h1', { class: 'doc-title' }, meta.title),
    ),
    h('main', { class: 'reader' },
      meta.ocrPages > 0
        ? h('div', { class: 'notice' }, `${meta.ocrPages} page(s) were recognised with OCR, so some words may be wrong.`)
        : null,
      article,
    ),
  );
}

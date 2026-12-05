// @vitest-environment jsdom
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { readArticle } from '../src/sources/article';
import { htmlBlocks, textBlocks, tidy, type Block } from '../src/sources/blocks';
import { readDocx, SourceError } from '../src/sources/docx';
import { readEpub, resolvePath } from '../src/sources/epub';
import { paginate, splitLong } from '../src/sources/paginate';
import { blocksToText, charsetOf, decodeText, titleFromText } from '../src/sources/textfile';
import { cleanUrl, isJustUrl } from '../src/sources/web';
import { buildZip } from '../src/zip';

// The test browser's own Blob cannot be read as a stream; the real one can (as in every browser).
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });

const html = (body: string, head = '') => new DOMParser().parseFromString(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, 'text/html');
const words = (n: number, word = 'lorem') => Array.from({ length: n }, (_, i) => `${word}${i % 7}`).join(' ') + '.';
const enc = (s: string) => new TextEncoder().encode(s);
const zip = (files: Record<string, string | Uint8Array>) =>
  buildZip(Object.entries(files).map(([name, data]) => ({ name, data: typeof data === 'string' ? enc(data) : data })));

describe('htmlBlocks', () => {
  it('gives paragraphs and headings in reading order and leaves out menus, scripts and hidden parts', () => {
    const doc = html(`
      <nav><a href="/">Home</a> <a href="/news">News</a></nav>
      <h1>Rates held   steady</h1>
      <p>The committee kept the rate<sup>1</sup> at <b>8.25%</b>,<br>as expected<a href="#fn2" class="footnote-ref">2</a>.<a href="/more">3</a></p>
      <script>alert(1)</script><style>p{color:red}</style>
      <div hidden>Secret</div><p style="display:none">Also secret</p><span aria-hidden="true">x</span>
      <h2>What happens next</h2>
      <div>Loose text in a div <span>with a span</span></div>
      <form><input value="email"><button>Subscribe</button></form>`);
    expect(htmlBlocks(doc.body)).toEqual([
      { text: 'Rates held steady', heading: 1 },
      { text: 'The committee kept the rate at 8.25%, as expected.3' },
      { text: 'What happens next', heading: 2 },
      { text: 'Loose text in a div with a span' },
    ]);
  });

  it('numbers and bullets list points, also in lists inside lists', () => {
    const doc = html('<ol start="3"><li>Three</li><li>Four<ul><li>inner</li></ul></li></ol><ul><li>Dot</li><li></li></ul>');
    expect(htmlBlocks(doc.body).map((b) => b.text)).toEqual(['3. Three', '4. Four', '• inner', '• Dot']);
  });

  it('reads a table row by row and keeps the lines of a code block apart at blank lines', () => {
    const doc = html('<table><tr><th>Year</th><th>Rate</th></tr><tr><td>2025</td><td> 7.5% </td></tr></table><pre>one\n  two\n\nthree</pre>');
    expect(htmlBlocks(doc.body).map((b) => b.text)).toEqual(['Year | Rate', '2025 | 7.5%', 'one two', 'three']);
  });
});

describe('textBlocks', () => {
  it('joins the lines of text that was wrapped at a fixed width, and mends words cut at a line end', () => {
    const text = 'The quick brown fox jumps over the lazy docu-\nment and keeps on running through the well-\nKnown fields.\n\nSecond paragraph\nends here.\n\nThird one.\n\nFourth.';
    expect(textBlocks(text).map((b) => b.text)).toEqual([
      'The quick brown fox jumps over the lazy document and keeps on running through the well- Known fields.',
      'Second paragraph ends here.', 'Third one.', 'Fourth.',
    ]);
  });

  it('takes each line as a paragraph when the text has no blank lines', () => {
    expect(textBlocks('Line one.\r\nLine two.\rLine three.').map((b) => b.text)).toEqual(['Line one.', 'Line two.', 'Line three.']);
  });

  it('does not touch hyphens inside a line', () => {
    const text = 'Costs pre- and post-merger were compared in depth.\n\nNext.\n\nMore.\n\nLast.';
    expect(textBlocks(text)[0].text).toBe('Costs pre- and post-merger were compared in depth.');
  });

  it('knows headings written with # or underlined, and drops rule lines', () => {
    const text = '# Big title #\n\nIntro.\n\nSection\n-------\n\nBody.\n\n* * *\n\n### Small\nMore.';
    expect(textBlocks(text)).toEqual([
      { text: 'Big title', heading: 1 }, { text: 'Intro.' }, { text: 'Section', heading: 2 }, { text: 'Body.' }, { text: 'Small', heading: 3 }, { text: 'More.' },
    ]);
  });

  it('reads Markdown without its signs', () => {
    const md = '# The **plan**\n\nSee [the report](https://example.com/r.pdf) and `run()`; it is *very* __important__.\n\n- [ ] first point\n- second point\n  continues here\n1) numbered\n\n> quoted line\n\n---\n\n```js\nlet a = 1;\n```\n\n![chart](c.png)\n\nsnake_case_name stays.';
    expect(textBlocks(md, { markdown: true })).toEqual([
      { text: 'The plan', heading: 1 },
      { text: 'See the report and run(); it is very important.' },
      { text: '• first point' },
      { text: '• second point continues here' },
      { text: '1. numbered' },
      { text: 'quoted line' },
      { text: 'let a = 1;' },
      { text: 'snake_case_name stays.' },
    ]);
  });
});

describe('pages for documents without pages', () => {
  it('cuts a very long paragraph at sentence ends', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} says a little about something or other.`).join(' ');
    const parts = splitLong(long, 500);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((p) => p.length <= 500 && /\.$/.test(p))).toBe(true);
    expect(parts.join(' ')).toBe(long);
    expect(splitLong('x'.repeat(1200), 500).map((p) => p.length)).toEqual([500, 500, 200]);
  });

  it('fills pages to a comfortable length and never loses or reorders a paragraph', () => {
    const blocks: Block[] = Array.from({ length: 60 }, (_, i) => ({ text: `${i}: ${words(40 + (i % 5) * 30)}` }));
    const { pages, charCount, headings } = paginate(blocks);
    expect(pages.map((p) => p.page)).toEqual(pages.map((_, i) => i + 1));
    expect(pages.flatMap((p) => p.paragraphs)).toEqual(blocks.map((b) => b.text));
    expect(charCount).toBe(blocks.reduce((n, b) => n + b.text.length, 0));
    expect(headings).toEqual([]);
    const sizes = pages.map((p) => p.paragraphs.join('').length);
    expect(Math.max(...sizes)).toBeLessThan(1900 * 1.6);
    expect(Math.min(...sizes.slice(0, -1))).toBeGreaterThan(1900 * 0.5);
  });

  it('starts a new page at a new part and at a main heading, keeps a heading with its text, and counts paragraphs for headings', () => {
    const blocks: Block[] = [
      { text: 'Book title', heading: 1 },
      { text: words(150) },
      { text: 'Chapter one', heading: 2, breakBefore: true },
      { text: words(60) },
      { text: 'A section', heading: 3 },
      { text: words(60) },
      { text: 'Chapter two', heading: 2 },
      { text: words(60) },
    ];
    const { pages, headings } = paginate(blocks);
    expect(pages.map((p) => p.paragraphs[0])).toEqual(['Book title', 'Chapter one', 'Chapter two']);
    expect(pages[1].paragraphs[2]).toBe('A section');
    // h1, h2, h3 used: levels 0, 1, 2
    expect(headings).toEqual([[0, 0], [2, 1], [4, 2], [6, 1]]);
  });

  it('puts a heading that would sit at the foot of a page onto the next page', () => {
    const blocks: Block[] = [{ text: 'Title', heading: 1 }, { text: words(270) }, { text: 'Late heading', heading: 2 }, { text: words(50) }];
    const { pages } = paginate(blocks);
    expect(pages).toHaveLength(2);
    expect(pages[1].paragraphs[0]).toBe('Late heading');
  });

  it('keeps Word’s own pages when asked to', () => {
    const blocks: Block[] = [{ text: words(30) }, { text: 'Heading', heading: 1 }, { text: words(600) }, { text: words(20), breakBefore: true }, { text: words(10) }];
    const { pages } = paginate(blocks, { fixed: true });
    expect(pages).toHaveLength(2);
    expect(pages[1].paragraphs).toHaveLength(2);
    // (the long paragraph is still cut into readable pieces, on its own page)
    expect(pages[0].paragraphs.length).toBeGreaterThan(3);
  });
});

// ---------- Word ----------

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (text: string, pPr = '', before = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r>${before}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const docx = (body: string, more: Record<string, string> = {}) => zip({
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
  'word/styles.xml': `<w:styles ${W}>
    <w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/></w:style>
    <w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style>
    <w:style w:type="paragraph" w:styleId="Kop2"><w:name w:val="heading 2"/></w:style>
    <w:style w:type="paragraph" w:styleId="Custom"><w:name w:val="My heading"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>
  </w:styles>`,
  'word/numbering.xml': `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>
    <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
  </w:numbering>`,
  ...more,
});
const num = (id: number, level = 0) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
const style = (id: string) => `<w:pStyle w:val="${id}"/>`;

describe('Word documents', () => {
  it('reads paragraphs, headings in any language of Word, lists and tables', async () => {
    const file = await docx(
      p('Annual review', style('Titel')) +
      p('Introduction', style('berschrift1')) +
      `<w:p><w:r><w:t>Split </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>across</w:t></w:r><w:r><w:tab/><w:t>runs</w:t><w:br/><w:t>and lines</w:t><w:footnoteReference w:id="2"/></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:ins><w:r><w:t> added</w:t></w:r></w:ins></w:p>` +
      p('', '', '') +
      p('First', num(1)) + p('Second', num(1)) + p('inner a', num(1, 1)) + p('inner b', num(1, 1)) + p('Third', num(1)) + p('inner again', num(1, 1)) +
      p('A point', style('ListBullet')) +
      p('Details', style('Kop2')) +
      p('Own style heading', style('Custom')) +
      p('Outline heading', '<w:outlineLvl w:val="0"/>') +
      `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Year</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Rate</w:t></w:r></w:p><w:p><w:r><w:t>(avg)</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>2025</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>` +
      `<w:sdt><w:sdtContent>${p('Inside a content control')}</w:sdtContent></w:sdt>`,
    );
    const r = await readDocx(file);
    expect(r.title).toBe('Annual review');
    expect(r.realPages).toBe(false);
    expect(r.blocks).toEqual([
      { text: 'Annual review', heading: 1 },
      { text: 'Introduction', heading: 1 },
      { text: 'Split across runs and lines added' },
      { text: '1. First' }, { text: '2. Second' }, { text: 'a. inner a' }, { text: 'b. inner b' }, { text: '3. Third' }, { text: 'a. inner again' },
      { text: '• A point' },
      { text: 'Details', heading: 2 },
      { text: 'Own style heading', heading: 3 },
      { text: 'Outline heading', heading: 1 },
      { text: 'Year | Rate (avg)' }, { text: '2025' },
      { text: 'Inside a content control' },
    ]);
  });

  it('takes the title the author filled in, but not a template’s left-over', async () => {
    const core = (t: string) => ({ 'docProps/core.xml': `<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${t}</dc:title></cp:coreProperties>` });
    expect((await readDocx(await docx(p('Text'), core('Board pack Q3')))).title).toBe('Board pack Q3');
    expect((await readDocx(await docx(p('Text'), core('Microsoft Word')))).title).toBeNull();
  });

  it('follows the pages Word laid out when the file records them', async () => {
    const page = words(120);
    const brk = '<w:lastRenderedPageBreak/>';
    const file = await docx(
      p(page) + p(page) +
      p(page, '', brk) + // a page starts with this paragraph
      `<w:p><w:r><w:t>${page} </w:t></w:r><w:r>${brk}<w:t>${page}</w:t></w:r></w:p>` + // a page starts inside this one
      p(page) + // … so the next paragraph is the first that is wholly on the new page
      p(page, '<w:pageBreakBefore/>') +
      `<w:p><w:r><w:t>Before a hard break</w:t><w:br w:type="page"/></w:r></w:p>` +
      p(page),
    );
    const r = await readDocx(file);
    expect(r.realPages).toBe(true);
    expect(r.blocks.map((b) => !!b.breakBefore)).toEqual([false, false, true, false, true, true, false, true]);
    // (the paragraph a page starts inside of is long, and is shown as two pieces)
    expect(paginate(r.blocks, { fixed: true }).pages.map((pg) => pg.paragraphs.length)).toEqual([2, 3, 1, 2, 1]);
  });

  it('explains what is wrong with a file that is not a Word document', async () => {
    await expect(readDocx(new Blob(['just some text']))).rejects.toThrow(SourceError);
    await expect(readDocx(await zip({ 'hello.txt': 'hi' }))).rejects.toThrow(/saved as \.docx or PDF/);
  });
});

// ---------- EPUB ----------

const xhtml = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`;
const opf = (extra = '', spine = '<itemref idref="c1"/><itemref idref="c2"/>') => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The   Long Walk</dc:title><dc:creator>A. Writer</dc:creator><meta name="cover" content="img1"/></metadata>
  <manifest>
    <item id="c1" href="text/ch%201.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="img1" href="images/cover.jpg" media-type="image/jpeg"/>${extra}
  </manifest><spine>${spine}</spine></package>`;
const epub = (more: Record<string, string | Uint8Array> = {}, opfText = opf()) => zip({
  mimetype: 'application/epub+zip',
  'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'OEBPS/content.opf': opfText,
  'OEBPS/text/ch 1.xhtml': xhtml('One', '<h1>Chapter One</h1><p>It began &amp; went on.</p><p>Second&#160;paragraph.</p>'),
  'OEBPS/text/ch2.xhtml': xhtml('Two', '<h1>Chapter Two</h1><p>It ended.</p>'),
  'OEBPS/nav.xhtml': xhtml('Contents', '<nav><ol><li><a href="text/ch%201.xhtml">Chapter One</a></li></ol></nav>'),
  'OEBPS/images/cover.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
  ...more,
});

describe('e-books', () => {
  it('resolves the paths inside a book', () => {
    expect(resolvePath('OEBPS/content.opf', 'text/ch%201.xhtml#p3')).toBe('OEBPS/text/ch 1.xhtml');
    expect(resolvePath('OEBPS/text/ch1.xhtml', '../images/a.jpg')).toBe('OEBPS/images/a.jpg');
    expect(resolvePath('content.opf', './ch1.xhtml')).toBe('ch1.xhtml');
  });

  it('reads the chapters in the order of the book, with its title, author and cover', async () => {
    const r = await readEpub(await epub());
    expect(r.title).toBe('The Long Walk');
    expect(r.author).toBe('A. Writer');
    expect(r.blocks).toEqual([
      { text: 'Chapter One', heading: 1, breakBefore: false },
      { text: 'It began & went on.' },
      { text: 'Second paragraph.' },
      { text: 'Chapter Two', heading: 1, breakBefore: true },
      { text: 'It ended.' },
    ]);
    expect(r.cover?.type).toBe('image/jpeg');
    expect(r.cover?.size).toBe(7);
    const paged = paginate(r.blocks);
    expect(paged.pages).toHaveLength(2);
    expect(paged.headings).toEqual([[0, 0], [3, 0]]);
  });

  it('reads chapters that are not well-formed XHTML too', async () => {
    const r = await readEpub(await epub({ 'OEBPS/text/ch2.xhtml': '<html><body><h2>Loose<p>Unclosed &nbsp; paragraph<br>next line</body></html>' }));
    expect(r.blocks.slice(3).map((b) => b.text)).toEqual(['Loose', 'Unclosed paragraph next line']);
  });

  it('says so when a book is copy-protected, but reads one that only has its fonts scrambled', async () => {
    const enc = (alg: string) => ({ 'META-INF/encryption.xml': `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="${alg}"/></EncryptedData></encryption>` });
    await expect(readEpub(await epub(enc('http://www.w3.org/2001/04/xmlenc#aes128-cbc')))).rejects.toThrow(/copy-protected/);
    expect((await readEpub(await epub(enc('http://www.idpf.org/2008/embedding')))).blocks).toHaveLength(5);
  });

  it('explains what is wrong with a file that is not a book', async () => {
    await expect(readEpub(new Blob(['nope']))).rejects.toThrow(SourceError);
    await expect(readEpub(await zip({ 'a.txt': 'x' }))).rejects.toThrow(/not an e-book/);
    await expect(readEpub(await epub({}, opf('', '')))).rejects.toThrow(/No readable text/);
  });
});

// ---------- web articles ----------

describe('web articles', () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `<p>Paragraph ${i} of the story. ${words(45, 'word')}</p>`).join('');
  const page = (article: string, head = '<title>Rates held steady | The Daily Ledger</title><meta property="og:site_name" content="The Daily Ledger"><meta name="author" content="Thandi Mokoena">') => html(`
    <header><nav><ul><li><a href="/">Home</a></li><li><a href="/markets">Markets</a></li><li><a href="/opinion">Opinion</a></li></ul></nav></header>
    <div class="cookie-banner">We use cookies. <button>Accept</button></div>
    <main><article>${article}</article></main>
    <aside class="sidebar related"><h3>Related stories</h3><ul><li><a href="/a">Other story one</a></li><li><a href="/b">Other story two</a></li></ul></aside>
    <footer><p>Copyright The Daily Ledger. <a href="/terms">Terms</a> <a href="/privacy">Privacy</a></p></footer>`, head);

  it('keeps the article and drops what surrounds it', () => {
    const doc = page(`<h1>Rates held steady</h1>${filler(6)}<h2>What next</h2>${filler(2)}`);
    const before = doc.body.innerHTML;
    const r = readArticle(doc);
    expect(doc.body.innerHTML).toBe(before); // the page itself is left as it was
    expect(r.title).toBe('Rates held steady');
    expect(r.site).toBe('The Daily Ledger');
    expect(r.byline).toBe('Thandi Mokoena');
    expect(r.blocks[0]).toEqual({ text: 'Rates held steady', heading: 1 });
    expect(r.blocks.filter((b) => b.text === 'Rates held steady')).toHaveLength(1);
    const text = r.blocks.map((b) => b.text).join('\n');
    expect(text).toContain('Paragraph 5 of the story.');
    expect(text).toContain('What next');
    for (const junk of ['Markets', 'cookies', 'Related stories', 'Other story one', 'Copyright', 'Privacy']) expect(text).not.toContain(junk);
    expect(r.blocks.some((b) => b.text === 'What next' && b.heading)).toBe(true);
  });

  it('uses the whole page when no article stands out', () => {
    const doc = html(`<h2>Notes</h2><div>${words(30)}</div><div>${words(30)}</div>`, '<title>Plain page</title>');
    const r = readArticle(doc);
    expect(r.title).toBe('Plain page');
    expect(r.blocks.map((b) => b.text)).toEqual(['Plain page', 'Notes', words(30), words(30)]);
  });

  it('says so when a page has no text to read', () => {
    expect(() => readArticle(html('<div id="app"></div><script>render()</script>', '<title>App</title>'))).toThrow(/No article text/);
  });
});

// ---------- text files and addresses ----------

describe('text files', () => {
  it('reads text however its letters were stored', () => {
    expect(decodeText(enc('Zoë – naïve'))).toBe('Zoë – naïve');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe('hi');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0xe9, 0x00]))).toBe('hé');
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x68, 0x00, 0xe9]))).toBe('hé');
    // an old Windows file: “café” with curly quotes is not valid UTF-8
    expect(decodeText(new Uint8Array([0x93, 0x63, 0x61, 0x66, 0xe9, 0x94]))).toBe('“café”');
    expect(decodeText(new Uint8Array([0xe9]), 'iso-8859-1')).toBe('é');
    expect(decodeText(new Uint8Array([0x68, 0x69]), 'no-such-charset')).toBe('hi');
  });

  it('finds the charset a page names', () => {
    expect(charsetOf('text/html; charset=ISO-8859-1')).toBe('iso-8859-1');
    expect(charsetOf('text/html', enc('<html><head><meta charset="windows-1252">'))).toBe('windows-1252');
    expect(charsetOf('', enc('<meta http-equiv="Content-Type" content="text/html; charset=utf-8">'))).toBe('utf-8');
    expect(charsetOf('text/html', enc('<html>'))).toBeNull();
  });

  it('writes paragraphs as a text file that reads back the same', () => {
    const blocks: Block[] = [
      { text: 'Title here', heading: 1 }, { text: 'First paragraph, quite short.' }, { text: 'Part two', heading: 3 },
      { text: words(80) }, { text: '• a point' }, { text: 'Year | Rate' }, { text: 'Hyphen at the end-' }, { text: 'lower case start' },
    ];
    const text = blocksToText(blocks);
    expect(text.startsWith('# Title here\n\nFirst paragraph, quite short.\n\n### Part two\n\n')).toBe(true);
    expect(textBlocks(text)).toEqual(blocks);
    // … also when every paragraph is short (which looks like wrapped text)
    const short: Block[] = Array.from({ length: 8 }, (_, i) => ({ text: `Short line ${i}-` }));
    expect(textBlocks(blocksToText(short))).toEqual(short);
  });

  it('makes a title from the first words', () => {
    expect(titleFromText([{ text: 'Meeting notes: the budget was discussed at length and then some more was said.' }])).toBe('Meeting notes');
    expect(titleFromText([{ text: 'Intro' }, { text: 'The real title', heading: 1 }])).toBe('The real title');
    expect(titleFromText([{ text: 'word '.repeat(40).trim() }]).length).toBeLessThanOrEqual(81);
    expect(titleFromText([])).toBe('Pasted text');
    expect(tidy('  a \u00a0 b\n')).toBe('a b');
  });
});

describe('web addresses', () => {
  it('finds the address in what was typed or shared', () => {
    expect(cleanUrl('https://example.com/a?b=1#part')).toBe('https://example.com/a?b=1');
    expect(cleanUrl('  example.com/story  ')).toBe('https://example.com/story');
    expect(cleanUrl('www.news.co.za')).toBe('https://www.news.co.za/');
    expect(cleanUrl('Worth a read: https://example.com/long-read. ')).toBe('https://example.com/long-read');
    expect(cleanUrl('(see http://example.org/x)')).toBe('http://example.org/x');
    for (const bad of ['', 'hello there', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/x', 'not a url.', 'https://nodots/x']) expect(cleanUrl(bad)).toBeNull();
  });

  it('tells a shared link from shared text', () => {
    expect(isJustUrl('https://example.com/a')).toBe(true);
    expect(isJustUrl(' https://example.com/a\n')).toBe(true);
    expect(isJustUrl('Look: https://example.com/a')).toBe(false);
    expect(isJustUrl('example.com')).toBe(false);
  });
});

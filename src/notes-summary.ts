// A summary of a document's highlights and notes, as plain text, a Word
// document or a PDF. The summary is worked out once (buildSummary) and then
// written in the chosen form, so all three say the same thing.
import { compareAnnotations, KIND_LABEL } from './annotations';
import { colorLabel, hexOf, rgbOf, shownColor } from './colors';
import { meaningOf } from './notes-filter';
import { kindOf, type Annotation, type MarkKind } from './types';
import { buildZip } from './zip';

/** page = in reading order under page headings; colour = grouped by what each colour means. */
export type Arrange = 'page' | 'colour';
export type SummaryFormat = 'docx' | 'pdf' | 'text';

export interface SummaryItem {
  kind: MarkKind;
  /** the colour as it looks on the page, "#rrggbb" */
  color: string;
  /** the marked words (empty for a sticky note) */
  quote: string;
  note: string;
  page: number;
  /** what the colour stands for ("Important"), or else how the mark looks ("Yellow highlight") */
  label: string;
}

export interface SummarySection {
  heading: string;
  /** colour arrangement: the colour of this group */
  color?: string;
  items: SummaryItem[];
}

export interface Summary {
  docTitle: string;
  arrange: Arrange;
  /** highlights, underlines, strike-throughs and sticky notes */
  marks: number;
  /** pen strokes (drawings are counted, not listed) */
  strokes: number;
  /** pages that carry a drawing */
  drawingPages: number[];
  /** the colours used that were given a meaning (name = what the colour is called, "Yellow") */
  legend: { color: string; name: string; label: string }[];
  sections: SummarySection[];
  /** e.g. "2026-12-04" */
  date: string;
}

/** "Important", or "Yellow highlight" when the colour has no meaning. */
export function markLabel(a: Annotation, meanings?: Record<string, string>): string {
  const kind = kindOf(a);
  const meaning = meaningOf(a.color, meanings);
  if (meaning) return meaning;
  if (kind === 'note') return 'Sticky note';
  return `${colorLabel(a.color, kind === 'highlight')} ${KIND_LABEL[kind].toLowerCase()}`;
}

export function buildSummary(
  docTitle: string,
  list: Annotation[],
  options: { arrange?: Arrange; meanings?: Record<string, string>; date?: Date } = {},
): Summary {
  const arrange = options.arrange ?? 'page';
  const meanings = options.meanings ?? {};
  const marks = list.filter((a) => kindOf(a) !== 'ink').sort(compareAnnotations);
  const ink = list.filter((a) => kindOf(a) === 'ink');
  type Keyed = SummaryItem & { key: string };
  const items = marks.map((a): Keyed => {
    const kind = kindOf(a);
    const meaning = meaningOf(a.color, meanings);
    return {
      kind,
      color: shownColor(kind === 'note' ? 'highlight' : kind, a.color),
      quote: kind === 'note' ? '' : a.quote.replace(/\s+/g, ' ').trim(),
      note: a.comment.trim(),
      page: a.page,
      label: markLabel(a, meanings),
      // Marks with the same meaning belong together, whatever their kind; without one, by look.
      key: meaning ? 'm:' + meaning.toLowerCase() : `${kind}:${hexOf(a.color)}`,
    };
  });

  const sections: (Omit<SummarySection, 'items'> & { items: Keyed[] })[] = [];
  if (arrange === 'page') {
    for (const it of items) {
      let s = sections[sections.length - 1];
      if (!s || s.heading !== `Page ${it.page}`) sections.push((s = { heading: `Page ${it.page}`, items: [] }));
      s.items.push(it);
    }
  } else {
    const byKey = new Map<string, (typeof sections)[number]>();
    for (const it of items) {
      let s = byKey.get(it.key);
      if (!s) {
        byKey.set(it.key, (s = { heading: it.label, color: it.color, items: [] }));
        sections.push(s);
      }
      s.items.push(it);
    }
    // Colours with a meaning come first, then the rest, each in reading order.
    const named = (x: (typeof sections)[number]) => (x.items[0].key.startsWith('m:') ? 0 : 1);
    sections.sort((x, y) => named(x) - named(y));
  }

  const legend: Summary['legend'] = [];
  for (const a of marks) {
    const label = meaningOf(a.color, meanings);
    const light = kindOf(a) === 'note' || kindOf(a) === 'highlight';
    const color = shownColor(light ? 'highlight' : kindOf(a), a.color);
    if (label && !legend.some((l) => l.color === color && l.label === label)) legend.push({ color, name: colorLabel(a.color, light), label });
  }
  const d = options.date ?? new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    docTitle,
    arrange,
    marks: marks.length,
    strokes: ink.length,
    drawingPages: [...new Set(ink.map((a) => a.page))].sort((a, b) => a - b),
    legend,
    sections: sections.map((s) => ({ ...s, items: s.items.map(({ key: _key, ...it }) => it) })),
    date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
  };
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "3 marks and 2 pen strokes, exported from ReadAloud on 2026-12-04" */
export function summaryLine(s: Summary): string {
  return `${plural(s.marks, 'mark')}${s.strokes ? ` and ${plural(s.strokes, 'pen stroke')}` : ''}, exported from ReadAloud on ${s.date}`;
}

function drawingsLine(s: Summary): string {
  if (s.drawingPages.length === 0) return '';
  return `Pen drawings on page${s.drawingPages.length === 1 ? '' : 's'} ${s.drawingPages.join(', ')} (see “PDF with my marks”).`;
}

/** What is written under a mark: its label in page order, its page when grouped by colour. */
function metaOf(s: Summary, it: SummaryItem): string {
  return s.arrange === 'page' ? it.label : `Page ${it.page}`;
}

// ---------- plain text ----------

/** The summary as a text file any app can open (no formatting marks). */
export function summaryText(s: Summary): string {
  const lines = [`Notes: ${s.docTitle}`, summaryLine(s)];
  if (s.legend.length) lines.push(`Colours: ${s.legend.map((l) => `${l.name} = ${l.label}`).join(' · ')}`);
  const indent = (text: string) => text.split('\n').map((l) => '  ' + l.trim()).join('\n');
  for (const sec of s.sections) {
    const heading = sec.heading.toUpperCase();
    lines.push('', '', heading, '-'.repeat(Math.min(60, heading.length)));
    for (const it of sec.items) {
      lines.push('');
      if (it.kind === 'note') lines.push(`Sticky note: ${it.note || '(empty)'}`);
      else {
        lines.push(`“${it.quote}”`);
        if (it.note) lines.push(indent(`Note: ${it.note}`));
      }
      lines.push(indent(metaOf(s, it)));
    }
  }
  const drawings = drawingsLine(s);
  if (drawings) lines.push('', '', drawings);
  return lines.join('\n') + '\n';
}

// ---------- Word (.docx) ----------

/** Text made safe for XML (characters XML does not allow are dropped). */
function xml(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const fill = (color: string) => hexOf(color).slice(1).toUpperCase();

/** One run of text; line breaks in it become line breaks in Word. */
function run(text: string, props = ''): string {
  const pieces = text.split('\n').map((t) => `<w:t xml:space="preserve">${xml(t)}</w:t>`).join('<w:br/>');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${pieces}</w:r>`;
}

function para(style: string, runs: string, extra = ''): string {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${extra}</w:pPr>${runs}</w:p>`;
}

/** A small block of colour (two shaded spaces). */
const swatch = (color: string) => run('\u00a0\u00a0', `<w:shd w:val="clear" w:color="auto" w:fill="${fill(color)}"/>`);

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function documentXml(s: Summary): string {
  const body: string[] = [
    para('Title', run(`Notes: ${s.docTitle}`)),
    para('Subtitle', run(summaryLine(s))),
  ];
  if (s.legend.length) {
    body.push(para('Legend', run('Colours:  ', '<w:b/>') + s.legend
      .map((l) => swatch(l.color) + run(` ${l.label}`)).join(run('     '))));
  }
  for (const sec of s.sections) {
    body.push(para('Heading1', (sec.color ? swatch(sec.color) + run(' ') : '') + run(sec.heading)));
    for (const it of sec.items) {
      const bar = `<w:pBdr><w:left w:val="single" w:sz="36" w:space="8" w:color="${fill(it.color)}"/></w:pBdr>`;
      if (it.kind === 'note') {
        body.push(para('Mark', run('Sticky note: ', '<w:b/>') + run(it.note || '(empty)'), bar + '<w:keepNext/>'));
      } else {
        const look = it.kind === 'highlight'
          ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill(it.color)}"/>`
          : it.kind === 'underline' ? `<w:u w:val="single" w:color="${fill(it.color)}"/>` : `<w:strike/>`;
        body.push(para('Mark', run(it.quote, look), bar + '<w:keepNext/>'));
        if (it.note) body.push(para('Note', run('Note: ', '<w:b/>') + run(it.note), bar + '<w:keepNext/>'));
      }
      body.push(para('Meta', run(metaOf(s, it)), bar));
    }
  }
  const drawings = drawingsLine(s);
  if (drawings) body.push(para('Meta', run(drawings)));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W_NS}><w:body>${body.join('')}` +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';
}

function stylesXml(): string {
  const style = (id: string, name: string, pPr: string, rPr: string, basedOn = 'Normal') =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ''}<w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${W_NS}>` +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    style('Title', 'Title', '<w:spacing w:after="60"/>', '<w:b/><w:sz w:val="40"/><w:szCs w:val="40"/>') +
    style('Subtitle', 'Subtitle', '<w:spacing w:after="240"/>', '<w:color w:val="666666"/><w:sz w:val="20"/>') +
    style('Legend', 'Legend', '<w:spacing w:after="240"/>', '<w:sz w:val="20"/>') +
    style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="28"/><w:szCs w:val="28"/>') +
    style('Mark', 'Mark', '<w:spacing w:before="160" w:after="0"/><w:ind w:left="284"/>', '') +
    style('Note', 'Note', '<w:spacing w:before="60" w:after="0"/><w:ind w:left="284"/>', '<w:i/>') +
    style('Meta', 'Meta', '<w:spacing w:before="40" w:after="160"/><w:ind w:left="284"/>', '<w:color w:val="666666"/><w:sz w:val="18"/>') +
    '</w:styles>';
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** The summary as a Word document. */
export async function summaryDocx(s: Summary): Promise<Blob> {
  const zip = await buildZip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    },
    {
      name: 'docProps/core.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
        `<dc:title>${xml(`Notes: ${s.docTitle}`)}</dc:title><dc:creator>ReadAloud</dc:creator></cp:coreProperties>`,
    },
    { name: 'word/document.xml', data: documentXml(s), compress: true },
    { name: 'word/styles.xml', data: stylesXml(), compress: true },
    {
      name: 'word/_rels/document.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
  ]);
  return new Blob([zip], { type: DOCX_MIME });
}

// ---------- PDF ----------

/** Splits text into lines no wider than `width`. Words too long for a line are cut. */
export function wrapText(text: string, width: number, measure: (t: string) => number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (measure(word) > width) {
        // Cut the word where the line is full.
        let n = word.length - 1;
        const room = line ? width - measure(line + ' ') : width;
        while (n > 1 && measure(word.slice(0, n)) > room) n--;
        if (line && measure(word.slice(0, n)) > room) { out.push(line); line = ''; continue; }
        out.push(line ? `${line} ${word.slice(0, n)}` : word.slice(0, n));
        line = '';
        word = word.slice(n);
      }
      const next = line ? `${line} ${word}` : word;
      if (measure(next) > width && line) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    out.push(line);
  }
  return out;
}

const SAME: Record<string, string> = { '\u2212': '-', '\u2010': '-', '\u2011': '-', '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ', '\u2192': '->', '\u2190': '<-', '\u2265': '>=', '\u2264': '<=', '\u2260': '!=', '\ufb01': 'fi', '\ufb02': 'fl' };

/** The summary as a PDF (A4). */
export async function summaryPdf(s: Summary): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Notes: ${s.docTitle}`);
  pdf.setCreator('ReadAloud');
  pdf.setProducer('ReadAloud');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  type Font = typeof regular;

  // The built-in PDF fonts know Western European letters; anything else is written as near as possible.
  const known = new Set(regular.getCharacterSet());
  const safe = (text: string) => {
    let out = '';
    for (const ch of text.replace(/\t/g, ' ')) {
      if (ch === '\n' || known.has(ch.codePointAt(0)!)) { out += ch; continue; }
      const plain = SAME[ch] ?? ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      out += plain && [...plain].every((c) => known.has(c.codePointAt(0)!)) ? plain : '?';
    }
    return out;
  };

  const W = 595.28, H = 841.89, M = 56, BOTTOM = 64;
  const width = W - 2 * M;
  const grey = rgb(0.42, 0.42, 0.44);
  const black = rgb(0.1, 0.1, 0.12);
  const colorOf = (hex: string) => { const [r, g, b] = rgbOf(hex); return rgb(r, g, b); };
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const room = (h: number) => { if (y - h < BOTTOM) { page = pdf.addPage([W, H]); y = H - M; } };

  /** Writes lines of text and moves down. `deco` draws behind or through each line (highlight, underline…). */
  const write = (lines: string[], font: Font, size: number, x: number, color = black, deco?: (x: number, base: number, w: number) => void) => {
    const leading = size * 1.42;
    for (const line of lines) {
      room(leading);
      const base = y - size;
      if (deco && line) deco(x, base, font.widthOfTextAtSize(line, size));
      if (line) page.drawText(line, { x, y: base, size, font, color });
      y -= leading;
    }
  };
  const lines = (text: string, font: Font, size: number, w: number) => wrapText(safe(text), w, (t) => font.widthOfTextAtSize(t, size));

  write(lines(`Notes: ${s.docTitle}`, bold, 20, width), bold, 20, M);
  y -= 2;
  write(lines(summaryLine(s), regular, 10, width), regular, 10, M, grey);
  if (s.legend.length) {
    y -= 8;
    let x = M;
    room(20);
    for (const l of s.legend) {
      const label = lines(l.label, regular, 10, width - 16)[0] ?? '';
      const w = regular.widthOfTextAtSize(label, 10) + 16;
      if (x + w > W - M && x > M) { x = M; y -= 18; room(20); }
      page.drawRectangle({ x, y: y - 11, width: 10, height: 10, color: colorOf(l.color) });
      page.drawText(label, { x: x + 15, y: y - 10, size: 10, font: regular, color: black });
      x += w + 14;
    }
    y -= 20;
  }

  const INDENT = 14;
  const FULL = H - M - BOTTOM;
  const layout = (it: SummaryItem) => {
    const quote = it.kind === 'note' ? [] : lines(it.quote, regular, 11, width - INDENT);
    const note = it.kind === 'note'
      ? lines(`Sticky note: ${it.note || '(empty)'}`, regular, 11, width - INDENT)
      : it.note ? lines(`Note: ${it.note}`, italic, 10.5, width - INDENT) : [];
    return { quote, note, height: (quote.length + note.length) * 11 * 1.42 + 10 * 1.42 + 12 };
  };
  const HEAD = 14 * 1.42 + 10;
  /** A mark stays together when it fits on a page under a heading; a longer one starts where there is room for a good piece of it. */
  const need = (height: number) => (height <= FULL - HEAD ? height : 110);
  for (const sec of s.sections) {
    y -= 14;
    // A heading is never left alone at the foot of a page: its first mark comes with it.
    const first = sec.items[0] ? layout(sec.items[0]) : null;
    room(HEAD + (first ? need(first.height) : 0));
    const headX = sec.color ? M + 18 : M;
    if (sec.color) page.drawRectangle({ x: M, y: y - 13, width: 12, height: 12, color: colorOf(sec.color) });
    write(lines(sec.heading, bold, 14, width - (headX - M)), bold, 14, headX);
    y -= 4;
    for (const [i, it] of sec.items.entries()) {
      const c = colorOf(it.color);
      const { quote, note, height } = i === 0 && first ? first : layout(it);
      room(need(height));
      y -= 6;
      const bar = (from: number, to: number, on = page) => on.drawRectangle({ x: M, y: to, width: 3.5, height: from - to, color: c });
      let top = y;
      let on = page;
      const flow = (ls: string[], font: Font, size: number, color = black, deco?: (x: number, base: number, w: number) => void) => {
        for (const l of ls) {
          const before = page;
          write([l], font, size, M + INDENT, color, deco);
          if (page !== before) { bar(top + 2, BOTTOM, on); on = page; top = H - M; }
        }
      };
      flow(quote, regular, 11, black,
        it.kind === 'highlight' ? (x, base, w) => page.drawRectangle({ x: x - 2, y: base - 3, width: w + 4, height: 14.5, color: c })
          : it.kind === 'underline' ? (x, base, w) => page.drawLine({ start: { x, y: base - 2 }, end: { x: x + w, y: base - 2 }, thickness: 1.2, color: c })
            : (x, base, w) => page.drawLine({ start: { x, y: base + 3.6 }, end: { x: x + w, y: base + 3.6 }, thickness: 1, color: c }));
      if (quote.length && note.length) y -= 2;
      flow(note, it.kind === 'note' ? regular : italic, it.kind === 'note' ? 11 : 10.5);
      flow([safe(metaOf(s, it))], regular, 9, grey);
      bar(top + 2, y + 4, on);
      y -= 4;
    }
  }
  const drawings = drawingsLine(s);
  if (drawings) {
    y -= 12;
    write(lines(drawings, regular, 9.5, width), regular, 9.5, M, grey);
  }

  const pages = pdf.getPages();
  const foot = safe(`Notes: ${s.docTitle}`);
  pages.forEach((p, i) => {
    const n = `${i + 1} / ${pages.length}`;
    const cut = wrapText(foot, width - 60, (t) => regular.widthOfTextAtSize(t, 8.5))[0] ?? '';
    p.drawText(cut === foot ? cut : cut + '…', { x: M, y: 36, size: 8.5, font: regular, color: grey });
    p.drawText(n, { x: W - M - regular.widthOfTextAtSize(n, 8.5), y: 36, size: 8.5, font: regular, color: grey });
  });
  return pdf.save();
}

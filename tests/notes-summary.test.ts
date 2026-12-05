import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { colourGroups, filterNotes, isFiltering, meaningOf, NO_FILTER } from '../src/notes-filter';
import { buildSummary, DOCX_MIME, markLabel, summaryDocx, summaryLine, summaryPdf, summaryText, wrapText } from '../src/notes-summary';
import { cleanMeanings, MEANING_MAX } from '../src/settings';
import type { Annotation } from '../src/types';
import { readZip } from '../src/zip';

const ann = (over: Partial<Annotation>): Annotation => ({
  id: 'a', docId: 'x', ranges: [{ p: 0, s: 0, e: 5 }], color: '#ffe45c', comment: '', quote: 'Hello', page: 1, createdAt: 1, updatedAt: 1, ...over,
});
const yellow1 = ann({ id: 'y1', quote: 'Cash is king', comment: 'Check with the bank' });
const green = ann({ id: 'g', color: '#9be28a', page: 2, ranges: [{ p: 4, s: 0, e: 5 }], quote: 'Résumé of the forecast' });
const red = ann({ id: 'r', kind: 'underline', color: '#d92d20', page: 2, ranges: [{ p: 5, s: 0, e: 5 }], quote: 'The covenant is tested', comment: 'Why quarterly?' });
const struck = ann({ id: 's', kind: 'strike', color: '#1d1d1f', page: 3, ranges: [{ p: 8, s: 0, e: 5 }], quote: 'No longer true' });
const sticky = ann({ id: 'n', kind: 'note', page: 3, ranges: [], quote: '', at: { x: 10, y: 10 }, comment: 'Ask Thandi' });
const yellow2 = ann({ id: 'y2', page: 4, ranges: [{ p: 12, s: 0, e: 5 }], quote: 'Hold  six weeks\nof cash' });
const ink1 = ann({ id: 'i1', kind: 'ink', page: 2, ranges: [], quote: '', color: '#2563eb', stroke: { w: 2, pts: [0, 0, 5, 5] } });
const ink2 = ann({ id: 'i2', kind: 'ink', page: 5, ranges: [], quote: '', color: '#2563eb', stroke: { w: 2, pts: [0, 0, 5, 5] } });
const all = [yellow2, ink2, sticky, struck, red, green, ink1, yellow1];
const meanings = { '#ffe45c': 'Important', '#d92d20': 'Disagree' };
const day = new Date(2026, 11, 4);

describe('what a colour means', () => {
  it('is found whatever way the colour was stored', () => {
    expect(meaningOf('#FFE45C', meanings)).toBe('Important');
    expect(meaningOf('yellow', meanings)).toBe('Important'); // the name older versions stored
    expect(meaningOf('#9be28a', meanings)).toBe('');
    expect(meaningOf('#ffe45c', undefined)).toBe('');
  });
  it('labels a mark by its meaning, and otherwise by how it looks', () => {
    expect(markLabel(yellow1, meanings)).toBe('Important');
    expect(markLabel(green, meanings)).toBe('Green highlight');
    expect(markLabel(red, {})).toBe('Red underline');
    expect(markLabel(struck)).toBe('Black strike-through');
    expect(markLabel(sticky, {})).toBe('Sticky note');
  });
  it('keeps saved meanings short and tidy, and drops what is not a colour', () => {
    const clean = cleanMeanings({ '#FFE45C': '  Very   important ', 'ffa3cf': 'Quote', '#9be28a': '   ', red: 'x', '#12345': 'x', '#d92d20': 7, '#8cc8ff': 'x'.repeat(80) });
    expect(clean).toEqual({ '#ffe45c': 'Very important', '#ffa3cf': 'Quote', '#8cc8ff': 'x'.repeat(MEANING_MAX) });
    expect(cleanMeanings(null)).toEqual({});
    expect(cleanMeanings(['a'])).toEqual({});
  });
});

describe('filtering the notes list', () => {
  it('does nothing until something is chosen', () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering({ ...NO_FILTER, query: '  ' })).toBe(false);
    expect(isFiltering({ ...NO_FILTER, colors: ['#ffe45c'] })).toBe(true);
    expect(filterNotes(all, NO_FILTER)).toEqual(all);
  });
  it('finds words in the marked text and in the notes, ignoring capitals and accents', () => {
    const ids = (query: string) => filterNotes(all, { ...NO_FILTER, query }, meanings).map((a) => a.id);
    expect(ids('CASH')).toEqual(['y2', 'y1']);
    expect(ids('resume')).toEqual(['g']);
    expect(ids('thandi')).toEqual(['n']);
    expect(ids('cash bank')).toEqual(['y1']); // every word must be there
    expect(ids('disagree')).toEqual(['r']); // what the colour means counts too
    expect(ids('zebra')).toEqual([]);
  });
  it('shows one kind of mark, or only those with a written note', () => {
    const ids = (kind: Parameters<typeof filterNotes>[1]['kind']) => filterNotes(all, { ...NO_FILTER, kind }).map((a) => a.id);
    expect(ids('highlight')).toEqual(['y2', 'g', 'y1']);
    expect(ids('underline')).toEqual(['r']);
    expect(ids('strike')).toEqual(['s']);
    expect(ids('note')).toEqual(['n']);
    expect(ids('ink')).toEqual(['i2', 'i1']);
    expect(ids('written')).toEqual(['n', 'r', 'y1']);
  });
  it('shows the chosen colours; drawings are left out of colour and word searches', () => {
    expect(filterNotes(all, { ...NO_FILTER, colors: ['#ffe45c'] }).map((a) => a.id)).toEqual(['y2', 'n', 'y1']);
    expect(filterNotes(all, { ...NO_FILTER, colors: ['#9be28a', '#d92d20'] }).map((a) => a.id)).toEqual(['r', 'g']);
    expect(filterNotes(all, { ...NO_FILTER, colors: ['#2563eb'] })).toEqual([]);
    expect(filterNotes(all, { query: 'cash', kind: 'written', colors: ['#ffe45c'] }).map((a) => a.id)).toEqual(['y1']);
  });
  it('lists the colours in use, named ones first, then the most used', () => {
    const groups = colourGroups(all, meanings);
    expect(groups.map((g) => `${g.meaning || g.name}:${g.count}`)).toEqual(['Important:3', 'Disagree:1', 'Black:1', 'Green:1']); // equal counts: as they come
    expect(groups[0]).toMatchObject({ key: '#ffe45c', color: '#ffe45c', name: 'Yellow' });
    expect(groups[1]).toMatchObject({ key: '#d92d20', name: 'Red' });
    expect(colourGroups([ink1, ink2])).toEqual([]);
  });
});

describe('the summary', () => {
  it('goes through the document page by page', () => {
    const s = buildSummary('Report', all, { meanings, date: day });
    expect(s.marks).toBe(6);
    expect(s.strokes).toBe(2);
    expect(s.drawingPages).toEqual([2, 5]);
    expect(s.date).toBe('2026-12-04');
    expect(summaryLine(s)).toBe('6 marks and 2 pen strokes, exported from ReadAloud on 2026-12-04');
    expect(s.sections.map((x) => x.heading)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
    expect(s.sections[1].items.map((i) => i.label)).toEqual(['Green highlight', 'Disagree']);
    expect(s.sections[3].items[0].quote).toBe('Hold six weeks of cash'); // line breaks inside a quote are spaces
    expect(s.legend).toEqual([{ color: '#ffe45c', name: 'Yellow', label: 'Important' }, { color: '#d92d20', name: 'Red', label: 'Disagree' }]);
  });
  it('or groups the marks by what their colour means', () => {
    const s = buildSummary('Report', all, { arrange: 'colour', meanings, date: day });
    expect(s.sections.map((x) => `${x.heading}:${x.items.length}`)).toEqual(['Important:3', 'Disagree:1', 'Green highlight:1', 'Black strike-through:1']); // named colours first
    expect(s.sections[0].items.map((i) => i.page)).toEqual([1, 3, 4]); // in reading order inside a group
    expect(s.sections[0].color).toBe('#ffe45c');
    // Two colours with the same meaning are one group.
    const same = buildSummary('Report', all, { arrange: 'colour', meanings: { ...meanings, '#9be28a': 'important' }, date: day });
    expect(same.sections[0].items.length).toBe(4);
  });
  it('says so plainly when there is one mark, and leaves the legend out when no colour has a meaning', () => {
    const s = buildSummary('Report', [green], { date: day });
    expect(summaryLine(s)).toBe('1 mark, exported from ReadAloud on 2026-12-04');
    expect(s.legend).toEqual([]);
    expect(summaryText(s)).not.toContain('Colours:');
  });

  it('as plain text without any formatting marks', () => {
    const byPage = summaryText(buildSummary('Report', all, { meanings, date: day }));
    expect(byPage.startsWith('Notes: Report\n6 marks and 2 pen strokes, exported from ReadAloud on 2026-12-04\nColours: Yellow = Important · Red = Disagree\n')).toBe(true);
    expect(byPage).toContain('\nPAGE 1\n------\n\n“Cash is king”\n  Note: Check with the bank\n  Important\n');
    expect(byPage).toContain('Sticky note: Ask Thandi\n  Important');
    expect(byPage).toContain('Pen drawings on pages 2, 5');
    expect(byPage).not.toMatch(/[#*>_]/);
    const byColour = summaryText(buildSummary('Report', all, { arrange: 'colour', meanings, date: day }));
    expect(byColour.indexOf('IMPORTANT\n')).toBeLessThan(byColour.indexOf('DISAGREE\n'));
    expect(byColour).toContain('“Cash is king”\n  Note: Check with the bank\n  Page 1');
    expect(byColour).toContain('Sticky note: Ask Thandi\n  Page 3');
    // A note of several lines stays several lines, all set in.
    const two = summaryText(buildSummary('R', [ann({ comment: 'One\nTwo' })], { date: day }));
    expect(two).toContain('“Hello”\n  Note: One\n  Two\n  Yellow highlight');
  });

  it('as a Word document that holds every mark, with awkward characters kept safe', async () => {
    const odd = ann({ id: 'o', page: 6, ranges: [{ p: 20, s: 0, e: 5 }], quote: 'A < B & "C" > D \u0001 – “naïve” 财务', comment: 'Line one\nLine two' });
    const blob = await summaryDocx(buildSummary('R&D <Plan>', [...all, odd], { meanings, date: day }));
    expect(blob.type).toBe(DOCX_MIME);
    const entries = await readZip(blob);
    expect(entries.map((e) => e.name).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
    // Word wants the list of contents first.
    expect(entries[0].name).toBe('[Content_Types].xml');
    const xml = await entries.find((e) => e.name === 'word/document.xml')!.text();
    expect(xml).toContain('Notes: R&amp;D &lt;Plan&gt;');
    expect(xml).toContain('A &lt; B &amp; &quot;C&quot; &gt; D  – “naïve” 财务'); // the control character is gone
    expect(xml).toContain('Line one</w:t><w:br/><w:t xml:space="preserve">Line two');
    expect(xml).toContain('w:fill="FFE45C"'); // the highlight colour
    expect(xml).toContain('<w:u w:val="single" w:color="D92D20"/>');
    expect(xml).toContain('<w:strike/>');
    expect(xml).not.toMatch(/[\u0000-\u0008]/);
    // Every tag that opens also closes.
    const open = (xml.match(/<w:p>/g) ?? []).length;
    expect(open).toBeGreaterThan(15);
    expect((xml.match(/<\/w:p>/g) ?? []).length).toBe(open);
    expect((xml.match(/<w:r>/g) ?? []).length).toBe((xml.match(/<\/w:r>/g) ?? []).length);
    const styles = await entries.find((e) => e.name === 'word/styles.xml')!.text();
    for (const id of ['Title', 'Subtitle', 'Legend', 'Heading1', 'Mark', 'Note', 'Meta']) {
      expect(styles).toContain(`w:styleId="${id}"`);
      expect(xml.includes(`<w:pStyle w:val="${id}"/>`)).toBe(true);
    }
  });

  it('as a PDF that runs over as many pages as it needs', async () => {
    const many: Annotation[] = [];
    for (let i = 0; i < 90; i++) {
      many.push(ann({ id: 'm' + i, page: 1 + (i >> 2), ranges: [{ p: i, s: 0, e: 5 }], color: i % 3 ? '#ffe45c' : '#8cc8ff',
        quote: 'The treasury policy requires a buffer of ninety days of operating cash outflows. '.repeat(1 + (i % 4)).trim(),
        comment: i % 5 ? '' : 'Compare with last year → 财务 “quoted” ≥ 10 %' }));
    }
    const bytes = await summaryPdf(buildSummary('Liquidity – “final” report', many, { meanings, date: day }));
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(3);
    expect(pdf.getTitle()).toBe('Notes: Liquidity – “final” report');
    const { width, height } = pdf.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([595, 842]); // A4
    // One mark is enough for a page, and no marks at all still gives a (nearly empty) page.
    expect((await PDFDocument.load(await summaryPdf(buildSummary('One', [green], { date: day })))).getPageCount()).toBe(1);
    expect((await PDFDocument.load(await summaryPdf(buildSummary('None', [], { date: day })))).getPageCount()).toBe(1);
  });
});

describe('fitting text into lines', () => {
  const measure = (t: string) => t.length; // every character one unit wide
  it('breaks between words and keeps every word', () => {
    const lines = wrapText('the quick brown fox jumps over the lazy dog', 12, measure);
    expect(lines).toEqual(['the quick', 'brown fox', 'jumps over', 'the lazy dog']);
    expect(lines.every((l) => l.length <= 12)).toBe(true);
  });
  it('keeps the line breaks the writer made', () => {
    expect(wrapText('one\ntwo three', 20, measure)).toEqual(['one', 'two three']);
    expect(wrapText('', 20, measure)).toEqual(['']);
  });
  it('cuts a word that is longer than a line', () => {
    const lines = wrapText('see abcdefghijklmnopqrstuvwxyz now', 10, measure);
    expect(lines.every((l) => l.length <= 10)).toBe(true);
    expect(lines.join('').replace(/ /g, '')).toBe('seeabcdefghijklmnopqrstuvwxyznow');
  });
});

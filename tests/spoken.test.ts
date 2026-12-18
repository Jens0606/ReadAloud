import { describe, expect, it } from 'vitest';
import { classify, KIND, NO_RULES, Spoken, type SpeechRules } from '../src/spoken';
import { buildModel, speakable } from '../src/textmodel';
import { GEOMETRY_VERSION, type DocText, type PageText } from '../src/types';

const rules = (r: Partial<SpeechRules>): SpeechRules => ({ ...NO_RULES, ...r });

/** A document of plain paragraphs (no positions): one page per array. */
function plain(...pages: string[][]): DocText {
  return { id: 'd', pages: pages.map((paragraphs, i) => ({ page: i + 1, paragraphs })) };
}

/** Says each sentence of a one-paragraph document with these rules. */
function say(text: string, r: Partial<SpeechRules>): string[] {
  const model = buildModel(plain([text]));
  const sp = new Spoken(model, undefined, rules(r));
  return model.sentences.map((s) => sp.text(s.index));
}

interface Row {
  text: string;
  /** type size (default 10) */
  size?: number;
  /** split into columns this far apart (page units) */
  cols?: string[];
  /** a small raised number after these letters: [offset, digits] */
  sup?: [number, string];
}

/** A page whose paragraphs are single lines, laid out top to bottom. */
function page(n: number, rows: Row[], startTop = 80, gap = 30): PageText {
  const runs: number[] = [];
  const paragraphs: string[] = [];
  let top = startTop;
  rows.forEach((row, p) => {
    const size = row.size ?? 10;
    if (row.cols) {
      const text = row.cols.join(' ');
      paragraphs.push(text);
      let at = 0;
      row.cols.forEach((c, k) => {
        runs.push(p, at, at + c.length, 60 + k * 150, top, c.length * size * 0.5, size, 0);
        at += c.length + 1;
      });
    } else if (row.sup) {
      const [o, digits] = row.sup;
      const text = row.text.slice(0, o) + digits + row.text.slice(o);
      paragraphs.push(text);
      runs.push(p, 0, o, 60, top, o * size * 0.5, size, 0);
      runs.push(p, o, o + digits.length, 60 + o * size * 0.5, top - size * 0.05, digits.length * size * 0.3, size * 0.6, 0);
      runs.push(p, o + digits.length, text.length, 60 + o * size * 0.5 + 6, top, (text.length - o) * size * 0.5, size, 0);
    } else {
      paragraphs.push(row.text);
      runs.push(p, 0, row.text.length, 60, top, Math.min(480, row.text.length * size * 0.5), size, 0);
    }
    top += gap;
  });
  return { page: n, paragraphs, w: 600, h: 840, runs: new Float32Array(runs) };
}

const BODY = 'The committee met in March and agreed the plan for the coming year without any changes at all.';

describe('what the voice says', () => {
  it('says a sentence exactly as before when no rule applies', () => {
    const texts = [
      'Plain words, nothing else.',
      'Introduction ........ 12',
      'A row === of symbols ### here.',
      '   Spaces   in   odd   places.  ',
      'Smith (2020) said so [12].',
      '—',
    ];
    for (const t of texts) {
      const model = buildModel(plain([t]));
      const sp = new Spoken(model);
      for (const s of model.sentences) {
        const want = /[\p{L}\p{N}]/u.test(speakable(s.text)) ? speakable(s.text) : '';
        expect(sp.text(s.index)).toBe(want);
        expect(sp.key(s.index)).toBe(want ? '' : '-');
      }
    }
  });

  it('leaves out citations in brackets', () => {
    const c = { citations: true };
    expect(say('Prices rose sharply (Smith, 2020).', c)).toEqual(['Prices rose sharply.']);
    expect(say('Prices rose (Smith and Jones 2019; Lee et al., 2021, p. 4) again.', c)).toEqual(['Prices rose again.']);
    expect(say('Smith (2020) argues that prices rose.', c)).toEqual(['Smith argues that prices rose.']);
    expect(say('Lee et al. (2019, pp. 3–5) agree.', c)).toEqual(['Lee et al. agree.']);
    expect(say('This is well known [12] and repeated [3, 4–7].', c)).toEqual(['This is well known and repeated.']);
    expect(say('It was shown before (see World Bank, 2020).', c)).toEqual(['It was shown before.']);
    expect(say('The same point is made again (ibid., p. 7).', c)).toEqual(['The same point is made again.']);
    expect(say('As reported [Brown 2011], sales fell.', c)).toEqual(['As reported, sales fell.']);
  });

  it('keeps brackets that are part of the text', () => {
    const c = { citations: true };
    for (const t of [
      'Sales rose (in 2008, by ten percent) and then fell.',
      'The sample (n = 45) was small.',
      'He wrote "recieve" [sic] twice.',
      'The fee (about 2000 rand) is due.',
    ]) expect(say(t, c)).toEqual([t]);
  });

  it('gives changed sentences a fingerprint, and unchanged ones none', () => {
    const model = buildModel(plain(['Prices rose (Smith, 2020). Nothing here changes.']));
    const sp = new Spoken(model, undefined, rules({ citations: true }));
    expect(sp.key(0)).toMatch(/^[0-9a-f]{8}$/);
    expect(sp.key(1)).toBe('');
    expect(sp.keys()).toEqual([{ i: 0, k: sp.key(0) }]);
  });

  it('applies pronunciation fixes to whole words, whatever the capitals', () => {
    const fixes = [{ from: 'Nguyen', to: 'win' }, { from: 'SARB', to: 'sarb' }, { from: 'per annum', to: 'per year' }];
    expect(say('Mr Nguyen and NGUYEN’s team met the SARB.', { fixes })).toEqual(['Mr win and win’s team met the sarb.']);
    expect(say('Nguyenson is someone else.', { fixes })).toEqual(['Nguyenson is someone else.']);
    expect(say('It pays 5% per  annum.', { fixes })).toEqual(['It pays 5% per year.']);
  });

  it('knows where each spoken word is in the sentence as written', () => {
    const text = 'Mr Nguyen agreed (Smith, 2020) quickly.';
    const model = buildModel(plain([text]));
    const sp = new Spoken(model, undefined, rules({ citations: true, fixes: [{ from: 'Nguyen', to: 'new yen' }] }));
    const said = sp.text(0);
    expect(said).toBe('Mr new yen agreed quickly.');
    const at = (word: string) => {
      const a = said.indexOf(word);
      const [s, e] = sp.range(0, a, a + word.length);
      return text.slice(s, e);
    };
    expect(at('Mr')).toBe('Mr');
    expect(at('new')).toBe('Nguyen');
    expect(at('yen')).toBe('Nguyen');
    expect(at('agreed')).toBe('agreed');
    expect(at('quickly')).toBe('quickly');
  });

  it('maps words correctly when only spaces were tidied', () => {
    const text = 'Odd    spacing   here.';
    const model = buildModel(plain([text]));
    const sp = new Spoken(model);
    const said = sp.text(0);
    const a = said.indexOf('here');
    const [s, e] = sp.range(0, a, a + 4);
    expect(text.slice(s, e)).toBe('here');
  });
});

describe('what is left out', () => {
  const foot = (text: string): Row => ({ text, size: 8 });
  const doc: DocText = {
    id: 'd',
    geom: GEOMETRY_VERSION,
    pages: [
      // 1: contents
      page(1, [
        { text: 'Contents', size: 16 },
        { text: 'Introduction ........ 3' },
        { text: 'Market review ........ 5' },
        { text: 'Outlook ........ 9' },
        { text: 'Risk management ........ 12' },
        { text: 'References ........ 20' },
      ]),
      // 2: body with a footnote number, a table, a caption and footnotes
      page(2, [
        { text: 'Introduction', size: 16 },
        { text: BODY, sup: [26, '1'] },
        { text: 'Table 1: Revenue by region' },
        { text: '', cols: ['Region', '2023', '2024'] },
        { text: '', cols: ['North', '1,200', '1,350'] },
        { text: '', cols: ['South', '980', '1,010'] },
        { text: 'Source: Company accounts.' },
        { text: 'The second paragraph carries on with ordinary sentences that should all be read aloud.' },
        ...Array.from({ length: 10 }, () => ({ text: BODY })),
        foot('1 See the minutes of the March meeting for the details.'),
        foot('2 Ibid., page four.'),
      ], 60, 36),
      // 3: references
      page(3, [
        { text: 'The closing paragraph is ordinary text and is read as usual by the voice.' },
        { text: 'References', size: 14 },
        { text: 'Brown, A. (2011). Markets and rates. London: Example Press.' },
        { text: 'Smith, J. and Jones, K. (2019). Liquidity. Journal of Examples, 4(2), 1–20.' },
        { text: 'World Bank (2020). Annual report. Washington.' },
        { text: 'Appendix A', size: 16 },
        { text: 'This appendix is ordinary text again and is read aloud like the rest.' },
      ]),
    ],
  };
  const model = buildModel(doc);
  const layout = classify(doc, model);
  const kindOf = (start: string) => {
    const p = model.paras.find((x) => x.text.startsWith(start));
    if (!p) throw new Error('no paragraph starts with ' + start);
    return layout.kind[p.index];
  };

  it('recognises contents pages', () => {
    expect(kindOf('Contents')).toBe(KIND.contents);
    expect(kindOf('Market review')).toBe(KIND.contents);
    expect(kindOf('References ....')).toBe(KIND.contents);
  });

  it('recognises tables, captions and source lines', () => {
    expect(kindOf('Table 1:')).toBe(KIND.caption);
    expect(kindOf('Region 2023')).toBe(KIND.table);
    expect(kindOf('North 1,200')).toBe(KIND.table);
    expect(kindOf('South 980')).toBe(KIND.table);
    expect(kindOf('Source: Company')).toBe(KIND.caption);
  });

  it('recognises footnotes and the numbers that point to them', () => {
    expect(kindOf('1 See the minutes')).toBe(KIND.footnote);
    expect(kindOf('2 Ibid.')).toBe(KIND.footnote);
    const para = model.paras.find((x) => x.page === 2 && x.text.includes('March1'))!;
    expect(layout.marks.get(para.index)).toEqual([26, 27]);
  });

  it('recognises the reference list and where it ends', () => {
    expect(kindOf('References')).toBe(KIND.contents); // the contents line
    const refHead = model.paras.find((x) => x.page === 3 && x.text === 'References')!;
    expect(layout.kind[refHead.index]).toBe(KIND.reference);
    expect(kindOf('Brown, A.')).toBe(KIND.reference);
    expect(kindOf('World Bank (2020)')).toBe(KIND.reference);
    expect(kindOf('Appendix A')).toBe(KIND.body);
    expect(kindOf('This appendix')).toBe(KIND.body);
  });

  it('leaves ordinary text alone', () => {
    expect(kindOf('Introduction')).toBe(KIND.contents); // on the contents page
    const heading = model.paras.find((x) => x.page === 2 && x.text === 'Introduction')!;
    expect(layout.kind[heading.index]).toBe(KIND.body);
    expect(kindOf('The second paragraph')).toBe(KIND.body);
    expect(kindOf('The closing paragraph')).toBe(KIND.body);
    const bodies = model.paras.filter((x) => x.page === 2 && x.text.startsWith('The committee'));
    for (const b of bodies) expect(layout.kind[b.index]).toBe(KIND.body);
  });

  it('skips what the rules say, and nothing else', () => {
    const all = new Spoken(model, layout, rules({ footnotes: true, tables: true, citations: true, contents: true }));
    const none = new Spoken(model, layout, NO_RULES);
    const first = (start: string) => model.paras.find((x) => x.text.startsWith(start))!.firstSentence;
    expect(none.silent(first('Market review'))).toBe(false);
    expect(all.silent(first('Market review'))).toBe(true);
    expect(all.reason(first('Market review'))).toBe('a contents or index page');
    expect(all.silent(first('North 1,200'))).toBe(true);
    expect(all.silent(first('1 See the minutes'))).toBe(true);
    expect(all.silent(first('Brown, A.'))).toBe(true);
    expect(all.silent(first('The second paragraph'))).toBe(false);
    // The footnote number is not read, and the words around it keep their place.
    const withMark = model.paras.find((x) => x.page === 2 && x.text.includes('March1'))!.firstSentence;
    expect(none.text(withMark)).toContain('March1');
    expect(all.text(withMark)).toBe(BODY);
    const a = all.text(withMark).indexOf('and agreed');
    const [s] = all.range(withMark, a, a + 3);
    expect(model.sentences[withMark].text.slice(s, s + 3)).toBe('and');
    // Only tables switched off: footnotes are read again.
    const some = new Spoken(model, layout, rules({ tables: true }));
    expect(some.silent(first('North 1,200'))).toBe(true);
    expect(some.silent(first('1 See the minutes'))).toBe(false);
  });

  it('steps over left-out sentences and measures only what is spoken', () => {
    const sp = new Spoken(model, layout, rules({ footnotes: true, tables: true, citations: true, contents: true }));
    const firstSpoken = sp.from(0);
    expect(model.paras[model.sentences[firstSpoken].para].text).toBe('Introduction');
    expect(model.sentences[firstSpoken].index).toBeGreaterThan(0);
    const cap = model.paras.find((x) => x.text.startsWith('Table 1:'))!.firstSentence;
    const next = sp.next(cap - 1);
    expect(model.paras[model.sentences[next].para].text.startsWith('The second paragraph')).toBe(true);
    expect(sp.prev(next)).toBe(cap - 1);
    expect(sp.total).toBeLessThan(model.totalChars);
    expect(sp.before(firstSpoken)).toBe(0);
    // Going on by some letters lands on a later spoken sentence; going back returns.
    const on = sp.ahead(firstSpoken, 400);
    expect(on).toBeGreaterThan(firstSpoken);
    expect(sp.ahead(on, -100000)).toBe(firstSpoken);
    expect(sp.silentIndices().length).toBeGreaterThan(8);
  });

  it('reads a left-out part when the reader asks for it', () => {
    const sp = new Spoken(model, layout, rules({ footnotes: true }));
    const i = model.paras.find((x) => x.text.startsWith('1 See the minutes'))!.firstSentence;
    expect(sp.silent(i)).toBe(true);
    expect(sp.quietParas().has(model.sentences[i].para)).toBe(true);
    const v = sp.version;
    sp.force(i);
    expect(sp.silent(i)).toBe(false);
    expect(sp.reason(i)).toBeNull();
    expect(sp.version).toBeGreaterThan(v);
    expect(sp.quietParas().has(model.sentences[i].para)).toBe(false);
  });

  it('recognises a contents page whose lines were joined into one paragraph', () => {
    // Dot leaders run to the right margin, so the lines look like one paragraph of prose.
    const lines = ['Introduction ........ 1', '1 Why liquidity matters ........ 3', '2 The numbers ........ 4', '3 Our advice ........ 5', 'References ........ 6'];
    const text = lines.join(' ');
    const runs: number[] = [0, 0, 8, 60, 80, 90, 16, 0];
    let at = 0;
    lines.forEach((line, k) => {
      runs.push(1, at, at + line.length, 60, 120 + k * 14, 480, 10, 0);
      at += line.length + 1;
    });
    const proseRuns = (para: number, t: string, top: number) => {
      const half = t.indexOf(' ', t.length / 2) + 1;
      return [para, 0, half, 60, top, 480, 10, 0, para, half, t.length, 60, top + 14, 300, 10, 0];
    };
    const doc: DocText = {
      id: 'c',
      geom: GEOMETRY_VERSION,
      pages: [
        { page: 1, paragraphs: ['Contents', text], w: 600, h: 840, runs: new Float32Array(runs) },
        // Two-line paragraphs of prose are not entries, even when a line ends in a number.
        { page: 2, paragraphs: [BODY, 'The loan was repaid in full during 2024 and the facility was then closed for good.'], w: 600, h: 840,
          runs: new Float32Array([...proseRuns(0, BODY, 80), ...proseRuns(1, 'The loan was repaid in full during 2024 and the facility was then closed for good.', 130)]) },
      ],
    };
    const m = buildModel(doc);
    const l = classify(doc, m);
    expect([...l.kind]).toEqual([KIND.contents, KIND.contents, KIND.body, KIND.body]);
  });

  it('does not mistake ordinary pages for lists or tables', () => {
    const prose: DocText = {
      id: 'p',
      geom: GEOMETRY_VERSION,
      pages: [page(1, [
        { text: 'Review of the year', size: 16 },
        { text: 'In 2023, 45 of the 120 firms we surveyed reported growth of more than 10 percent.' },
        { text: 'Total assets were 4,500 million at the end of 2024.' },
        { text: 'Figure 3 shows how the balance changed over the year.' },
        { text: 'Note: this policy applies to all staff from 1 March.' },
        { text: '1. Open the account. 2. Sign the form. 3. Send it back.' },
        { text: BODY },
      ])],
    };
    const m = buildModel(prose);
    const l = classify(prose, m);
    expect([...l.kind]).toEqual(new Array(m.paras.length).fill(KIND.body));
    expect(l.marks.size).toBe(0);
  });
});

describe('references to figures, tables and pages', () => {
  const c = { citations: true };
  it('leaves out "(see Table 3.2)" and similar, and keeps real brackets', () => {
    expect(say('Sales rose in the spring (see Table 3.2) and again later.', c)).toEqual(['Sales rose in the spring and again later.']);
    expect(say('Costs are shown in (Figure 4) clearly.', c)).toEqual(['Costs are shown in clearly.']);
    expect(say('This is covered in the next part (Chapter 5).', c)).toEqual(['This is covered in the next part.']);
    expect(say('Details follow (see pages 12–14 for more details) now.', c)).toEqual(['Details follow now.']);
    expect(say('Both appear [Exhibit B] here.', c)).toEqual(['Both appear here.']);
    expect(say('See Figures 2 and 3 (Figures 2, 3) for more.', c)).toEqual(['See Figures 2 and 3 for more.']);
    // ordinary brackets stay
    expect(say('The company (a large retailer) grew.', c)).toEqual(['The company (a large retailer) grew.']);
    expect(say('Part of the plan (the first part) failed.', c)).toEqual(['Part of the plan (the first part) failed.']);
    expect(say('We use the table (see below) often.', c)).toEqual(['We use the table (see below) often.']);
    expect(say('The result (see Figure 2) was clear.', c)).toEqual(['The result was clear.']);
  });
  it('says everything when the rule is off', () => {
    expect(say('Sales rose (see Table 3.2) later.', { citations: false })).toEqual(['Sales rose (see Table 3.2) later.']);
  });
});

describe('page numbers and headings repeated on every page', () => {
  const H = 840;
  /** a page with a header line near the top, a footer near the bottom, and body between */
  const pageWith = (n: number, header: string | null, footer: string | null, body: string): PageText => {
    const rows: { text: string; top: number }[] = [];
    if (header) rows.push({ text: header, top: 30 });
    rows.push({ text: body, top: 300 });
    if (footer) rows.push({ text: footer, top: H - 40 });
    const runs: number[] = [];
    rows.forEach((r, p) => runs.push(p, 0, r.text.length, 60, r.top, Math.min(480, r.text.length * 5), 10, 0));
    return { page: n, paragraphs: rows.map((r) => r.text), w: 600, h: H, runs: new Float32Array(runs) };
  };
  const doc = (): DocText => ({
    id: 'd', geom: GEOMETRY_VERSION,
    pages: Array.from({ length: 8 }, (_, i) =>
      pageWith(i + 1, i % 2 ? 'Human Resource Management' : `Chapter ${i + 1} Hiring and Firing ${i + 3}`, i % 2 ? `${i + 10}` : 'Noe, Hollenbeck 13th edition   vii', `Body paragraph number ${i} about hiring people into the firm.`)),
  });
  it('finds them: page numbers, alternating headings and footers with a number', () => {
    const model = buildModel(doc());
    const layout = classify(doc(), model);
    const kinds = model.paras.map((p) => layout.kind[p.index]);
    const running = model.paras.filter((p) => layout.kind[p.index] === KIND.running).map((p) => p.text);
    expect(running.length).toBeGreaterThanOrEqual(14);
    expect(model.paras.filter((p) => /^Body paragraph/.test(p.text)).every((p) => layout.kind[p.index] === KIND.body)).toBe(true);
    expect(kinds.length).toBe(model.paras.length);
  });
  it('leaves out the nonsense a scanned cover produces', () => {
    const d: DocText = { id: 'c', geom: GEOMETRY_VERSION, pages: [
      { page: 1, ocr: true, paragraphs: ['Thirteenth =] U Edition', '\\ fom BF A SEE N F v or rat TT | hs'] },
      { page: 2, paragraphs: ['A normal first paragraph of the book.'] },
    ] };
    const model = buildModel(d);
    const layout = classify(d, model);
    expect(model.paras.filter((p) => p.page === 1).every((p) => layout.kind[p.index] === KIND.running)).toBe(true);
    expect(model.paras.filter((p) => p.page === 2).every((p) => layout.kind[p.index] !== KIND.running)).toBe(true);
  });
  it('is not said aloud when the rule is on, and is when it is off', () => {
    const d = doc();
    const model = buildModel(d);
    const layout = classify(d, model);
    const on = new Spoken(model, layout, rules({ running: true }));
    const off = new Spoken(model, layout, rules({ running: false }));
    const said = (sp: Spoken) => model.sentences.map((s) => sp.text(s.index)).filter(Boolean);
    expect(said(on).some((t) => /Human Resource Management|Chapter \d|vii|Noe,/.test(t))).toBe(false);
    expect(said(on).filter((t) => /^Body paragraph/.test(t)).length).toBe(8);
    expect(said(off).some((t) => /Human Resource Management/.test(t))).toBe(true);
  });
  it('keeps a heading that only occurs once or twice, and large chapter titles at the top', () => {
    const pages = Array.from({ length: 6 }, (_, i) => pageWith(i + 1, i < 2 ? 'Summary of findings' : null, null, `Body ${i} text goes here for a while.`));
    const d: DocText = { id: 'd', geom: GEOMETRY_VERSION, pages };
    const model = buildModel(d);
    const layout = classify(d, model);
    expect(model.paras.every((p) => layout.kind[p.index] === KIND.body)).toBe(true);
  });
});

describe('the key of a running heading', () => {
  it('ignores page numbers at either end, in digits or roman numerals', async () => {
    const { runningKey } = await import('../src/spoken');
    expect(runningKey('Human Resource Management 17')).toBe(runningKey('Human Resource Management 18'));
    expect(runningKey('vii Preface')).toBe(runningKey('viii Preface'));
    expect(runningKey('Chapter 3 | Hiring')).toBe(runningKey('Chapter 4 | Hiring'));
    expect(runningKey('Noe, Hollenbeck   vii')).toBe(runningKey('Noe, Hollenbeck   ix'));
    expect(runningKey('Hiring')).not.toBe(runningKey('Firing'));
  });
});

describe('reviewed edge cases', () => {
  it('tells scan nonsense from a short real page', async () => {
    const { looksLikeScanNonsense } = await import('../src/spoken');
    expect(looksLikeScanNonsense('\\ fom BF A SEE N F v or rat TT | hs cial WAGE" Ed -. — | 9 iS \\ J 1] 4 J] | 9g VY EE ea 7 Ny BR pall BF TX WIE 8')).toBe(true);
    expect(looksLikeScanNonsense('Dear John, the meeting is on Friday at nine. Please bring the report and the signed forms.')).toBe(false);
    expect(looksLikeScanNonsense('Preface')).toBe(false);
  });
  it('keeps labels such as (Step 1), and still drops (see Box 3) and (Figure 4)', async () => {
    const { Spoken, classify } = await import('../src/spoken');
    const { buildModel } = await import('../src/textmodel');
    const doc = { id: 'x', geom: 2, pages: [{ page: 1, paragraphs: ['Mix the paste (Step 1) and wait (see Box 3). The result is shown below (Figure 4) as agreed.'] }] } as any;
    const model = buildModel(doc);
    const sp = new Spoken(model, classify(doc, model), { footnotes: true, tables: true, citations: true, contents: true, running: true, fixes: [] });
    const said = model.sentences.map((x) => sp.text(x.index)).join(' ');
    expect(said).toContain('(Step 1)');
    expect(said).not.toContain('Box 3');
    expect(said).not.toContain('Figure 4');
  });
});

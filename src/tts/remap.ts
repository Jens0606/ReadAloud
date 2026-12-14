// When a document's text is read again, its sentences are numbered afresh.
// Audio that took hours to make is matched to the new numbering by what the
// sentence says, so only sentences whose wording changed are made again.

/**
 * For every new sentence, the number of the old sentence that says exactly the
 * same (or -1). Repeated sentences are matched in order, each old one only once.
 */
export function sentenceMap(oldTexts: string[], newTexts: string[]): number[] {
  const where = new Map<string, number[]>();
  oldTexts.forEach((t, i) => {
    const key = t.replace(/\s+/g, ' ').trim();
    const list = where.get(key);
    if (list) list.push(i);
    else where.set(key, [i]);
  });
  const next = new Map<string, number>();
  return newTexts.map((t) => {
    const key = t.replace(/\s+/g, ' ').trim();
    const list = where.get(key);
    if (!list) return -1;
    const at = next.get(key) ?? 0;
    if (at >= list.length) return -1;
    next.set(key, at + 1);
    return list[at];
  });
}

// Finding marks in the notes list: by words, by colour and by kind.
import { colorLabel, hexOf, shownColor } from './colors';
import { fold } from './search';
import { kindOf, type Annotation } from './types';

/** written = marks that carry a note the reader typed. */
export type KindFilter = 'all' | 'written' | 'highlight' | 'underline' | 'strike' | 'note' | 'ink';

export interface NotesFilter {
  /** words to look for in the marked text and the notes */
  query: string;
  kind: KindFilter;
  /** colours to show ("#rrggbb" as stored); none = every colour */
  colors: string[];
}

export const NO_FILTER: NotesFilter = { query: '', kind: 'all', colors: [] };

export const isFiltering = (f: NotesFilter) => f.query.trim() !== '' || f.kind !== 'all' || f.colors.length > 0;

/** What the reader said a colour stands for ('' when nothing). */
export function meaningOf(color: string, meanings: Record<string, string> | undefined): string {
  return (meanings?.[hexOf(color)] ?? '').trim();
}

/** A mark's colour is treated as a highlighter colour (kept light) unless it underlines or strikes through. */
const isLight = (a: Annotation) => kindOf(a) === 'highlight' || kindOf(a) === 'note';

export interface ColourGroup {
  /** the colour as stored, "#rrggbb" */
  key: string;
  /** the colour as it looks on the page */
  color: string;
  /** "Yellow" */
  name: string;
  /** "Important", or '' */
  meaning: string;
  count: number;
}

/**
 * The colours used by the marks of a document (drawings aside), the most
 * used first. Colours with a meaning come before those without.
 */
export function colourGroups(list: Annotation[], meanings?: Record<string, string>): ColourGroup[] {
  const groups = new Map<string, ColourGroup>();
  for (const a of list) {
    if (kindOf(a) === 'ink') continue;
    const key = hexOf(a.color);
    const g = groups.get(key);
    if (g) g.count++;
    else {
      groups.set(key, {
        key,
        color: shownColor(isLight(a) ? 'highlight' : kindOf(a), a.color),
        name: colorLabel(a.color, isLight(a)),
        meaning: meaningOf(a.color, meanings),
        count: 1,
      });
    }
  }
  return [...groups.values()].sort((a, b) => Number(!!b.meaning) - Number(!!a.meaning) || b.count - a.count);
}

/** The marks that pass the filter, in the order given. */
export function filterNotes(list: Annotation[], f: NotesFilter, meanings?: Record<string, string>): Annotation[] {
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  return list.filter((a) => {
    const kind = kindOf(a);
    if (f.kind === 'written') {
      if (kind === 'ink' || !a.comment.trim()) return false;
    } else if (f.kind !== 'all' && kind !== f.kind) return false;
    // Drawings have no words, and colours are told apart for marks on text only.
    if (kind === 'ink') return f.colors.length === 0 && words.length === 0;
    if (f.colors.length && !f.colors.includes(hexOf(a.color))) return false;
    if (words.length === 0) return true;
    const hay = fold(`${a.quote} ${a.comment} ${meaningOf(a.color, meanings)}`);
    return words.every((w) => hay.includes(w));
  });
}

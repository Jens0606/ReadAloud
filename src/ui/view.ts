// What the reader needs from a way of showing the document (real PDF pages,
// or reflowed text), plus helpers shared by both.
import { normalizeRanges, type TextPos } from '../annotations';
import type { Annotation, MarkKind, TextRange } from '../types';

export type { TextPos };

/** A text mark that is still being drawn. */
export interface MarkPreview {
  kind: MarkKind;
  color: string;
  ranges: TextRange[];
}

/** A place on a page: page units from its top-left corner; `scale` is screen pixels per unit. */
export interface PagePoint {
  page: number;
  x: number;
  y: number;
  scale: number;
  /** the page's size in page units */
  w: number;
  h: number;
}

/** A pen stroke that is still being drawn. */
export interface InkPreview {
  page: number;
  color: string;
  w: number;
  pts: number[];
}

export interface DocView {
  readonly el: HTMLElement;
  readonly kind: 'pages' | 'text';
  /** Mark the sentence being read (null clears). */
  setActiveSentence(i: number | null): void;
  /** Mark the word being read: offsets inside sentence i. */
  setActiveWord(i: number, start: number, end: number): void;
  clearWord(): void;
  /** Where a sentence is on screen right now, if it is laid out. */
  sentenceRect(i: number): DOMRect | null;
  scrollToSentence(i: number, behavior: ScrollBehavior): void;
  scrollToRange(r: TextRange, behavior: ScrollBehavior): void;
  setAnnotations(list: Annotation[]): void;
  /** The text under a point on screen; with `nearest`, the closest text if the point is not on any. */
  locate(x: number, y: number, nearest?: boolean): TextPos | null;
  /** Shows a text mark while it is being drawn (null clears it). */
  setPreview(p: MarkPreview | null): void;
  /** Page view only: the place on a page under a point on screen (`onPage` forces that page). */
  pagePoint?(x: number, y: number, onPage?: number): PagePoint | null;
  /** Page view only: shows a pen stroke while it is being drawn (null clears it). */
  setInkPreview?(p: InkPreview | null): void;
  /** Scrolls to a page (and a height on it, in page units). */
  scrollToPage(page: number, y: number | null, behavior: ScrollBehavior): void;
  /** Shows the places a search found; `current` is the one being looked at (-1: none). */
  setSearch(hits: TextRange[], current: number): void;
  /** The first sentence at or below a height on screen. */
  sentenceAtY(y: number): number | null;
  /** The page at a height on screen. */
  pageAtY(y: number): number | null;
  /** Shows a ribbon on the pages that have a bookmark. */
  setBookmarks(pages: number[]): void;
  /** Text view only: shows the paragraphs that are left out when reading aloud in grey. */
  setQuiet?(paras: Set<number>): void;
  setHidden?(paras: Set<number>): void;
  /** Called once the view's element has been added to the page. */
  mounted?(): void;
  destroy(): void;
}

// Every element that shows document text carries data-p (global paragraph
// number) and data-o (offset of its first character in that paragraph).

function offsetWithin(root: Element, node: Node, offset: number): number {
  const r = document.createRange();
  r.selectNodeContents(root);
  try {
    r.setEnd(node, offset);
  } catch {
    return 0;
  }
  return r.toString().length;
}

export function positionOf(node: Node, offset: number): TextPos | null {
  const start = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const el = start?.closest('[data-p]');
  if (!el) return null;
  const base = Number(el.getAttribute('data-o') ?? 0);
  return { para: Number(el.getAttribute('data-p')), offset: base + offsetWithin(el, node, offset) };
}

/** The text position under a point on screen, or null if there is no text there. */
export function locatePoint(x: number, y: number): TextPos | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !hit.closest('[data-p]')) return null;
  const d = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | undefined;
  let off = 0;
  if (d.caretPositionFromPoint) {
    const c = d.caretPositionFromPoint(x, y);
    node = c?.offsetNode;
    off = c?.offset ?? 0;
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    node = r?.startContainer;
    off = r?.startOffset ?? 0;
  }
  if (!node) return null;
  return positionOf(node, off) ?? positionOf(hit, 0);
}

/** Converts a DOM range into paragraph ranges. */
export function rangeToTextRanges(range: Range): TextRange[] {
  const common = range.commonAncestorContainer;
  const scope = (common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement) as Element | null;
  if (!scope) return [];
  const holder = scope.closest('[data-p]');
  const els = holder ? [holder] : Array.from(scope.querySelectorAll('[data-p]'));
  const out: TextRange[] = [];
  for (const el of els) {
    if (!range.intersectsNode(el)) continue;
    const base = Number(el.getAttribute('data-o') ?? 0);
    const len = el.textContent?.length ?? 0;
    const s = el.contains(range.startContainer) ? offsetWithin(el, range.startContainer, range.startOffset) : 0;
    const e = el.contains(range.endContainer) ? offsetWithin(el, range.endContainer, range.endOffset) : len;
    if (e > s) out.push({ p: Number(el.getAttribute('data-p')), s: base + s, e: base + e });
  }
  return normalizeRanges(out);
}

/** The user's current text selection inside `root`, as paragraph ranges. */
export function currentSelection(root: HTMLElement): { ranges: TextRange[]; rect: DOMRect } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const ranges = rangeToTextRanges(range);
  if (ranges.length === 0) return null;
  const rects = range.getClientRects();
  const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
  return { ranges, rect };
}

/** Finds the DOM boundary for a text position inside `root` (for programmatic selection). */
export function domPoint(root: HTMLElement, pos: TextPos): { node: Node; offset: number } | null {
  const els = root.querySelectorAll(`[data-p="${pos.para}"]`);
  let best: Element | null = null;
  for (const el of els) {
    const base = Number(el.getAttribute('data-o') ?? 0);
    const len = el.textContent?.length ?? 0;
    if (pos.offset >= base && pos.offset <= base + len) {
      best = el;
      if (pos.offset < base + len) break;
    }
  }
  if (!best) return null;
  let remaining = pos.offset - Number(best.getAttribute('data-o') ?? 0);
  const walker = document.createTreeWalker(best, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (remaining <= n.data.length) return { node: n, offset: remaining };
    remaining -= n.data.length;
    last = n;
  }
  return last ? { node: last, offset: last.data.length } : null;
}

/** Builds a DOM Range for character offsets inside an element's text,
 *  however that text is split into nodes (bionic mode, annotations…). */
export function rangeForOffsets(el: Element, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let pos = 0;
  let startSet = false;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length;
    if (!startSet && start <= pos + len) {
      range.setStart(n, Math.max(0, start - pos));
      startSet = true;
    }
    if (startSet && end <= pos + len) {
      range.setEnd(n, Math.max(0, end - pos));
      return range;
    }
    pos += len;
  }
  return startSet ? range : null;
}

const supportsHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/** Paints a named highlight (CSS Custom Highlight API) without touching the DOM,
 *  so it never disturbs the user's own text selection. */
export function paintHighlight(name: string, ranges: Range[], priority = 0) {
  if (!supportsHighlights) return;
  if (ranges.length === 0) {
    CSS.highlights.delete(name);
    return;
  }
  const hl = new Highlight(...ranges);
  hl.priority = priority;
  CSS.highlights.set(name, hl);
}

/** What a document was made from. */
export type SourceKind = 'pdf' | 'docx' | 'epub' | 'text' | 'web';

export interface DocMeta {
  id: string;
  title: string;
  fileName: string;
  size: number;
  pageCount: number;
  createdAt: number;
  lastOpenedAt: number | null;
  /** 0..1 */
  progress: number;
  /** Reading position: index of the current sentence. */
  position: number;
  /** Number of pages whose text came from OCR. */
  ocrPages: number;
  charCount: number;
  /** Small picture of the first page, shown in the library. */
  cover?: Blob;
  /** Pages the reader has marked to come back to. */
  bookmarks?: Bookmark[];
  /** How this document was last shown (absent: as the last document was). */
  view?: 'pages' | 'text';
  /** Bionic reading in the text view (absent: on). */
  bionic?: boolean;
  /** The folder it was put in (absent: none). */
  folder?: string;
  /** What the stored file is (absent: a PDF). Only PDFs have a page view. */
  source?: SourceKind;
  /** web: the address the article was fetched from */
  url?: string;
}

export const sourceOf = (d: Pick<DocMeta, 'source'>): SourceKind => d.source ?? 'pdf';

export interface Bookmark {
  id: string;
  page: number;
  /** the first sentence on screen when the bookmark was made */
  sentence: number;
  /** the reader's own name for it (empty: the words at that spot are shown) */
  name: string;
  /** the words at that spot */
  quote: string;
  createdAt: number;
}

export interface PageText {
  /** 1-based page number */
  page: number;
  paragraphs: string[];
  ocr?: boolean;
  /** Page size in page units (PDF points as displayed, i.e. after rotation). */
  w?: number;
  h?: number;
  /**
   * Where the text sits on the page: RUN_FIELDS numbers per run
   * [paragraph, start, end, x, top, width, height, font], offsets into the
   * paragraph text, positions in page units from the top-left corner,
   * font 0 = sans-serif, 1 = serif, 2 = monospace.
   */
  runs?: Float32Array;
}

export const RUN_FIELDS = 8;

/** Bump when extraction stores new information older documents lack. */
export const GEOMETRY_VERSION = 1;

export interface DocText {
  id: string;
  pages: PageText[];
  /** GEOMETRY_VERSION the pages were extracted with (absent on old documents). */
  geom?: number;
  /**
   * Documents that are not PDFs: their headings, as [paragraph index counted
   * through the whole document, level 0–2]. The chapter list is made from these.
   */
  headings?: [number, number][];
}

/** Kept for older code: a colour is now any "#rrggbb" string (older records hold a name). */
export type HighlightColor = string;

/** A stretch of text inside one paragraph (global paragraph index). */
export interface TextRange {
  p: number;
  s: number;
  e: number;
}

/**
 * highlight / underline / strike mark a stretch of text;
 * ink is one freehand pen stroke on a page; note is a sticky note on a page.
 */
export type MarkKind = 'highlight' | 'underline' | 'strike' | 'ink' | 'note';

export interface InkStroke {
  /** line width in page units */
  w: number;
  /** x0, y0, x1, y1 … in page units from the page's top-left corner */
  pts: number[];
}

export interface Annotation {
  id: string;
  docId: string;
  /** Absent on records made before the tool panel existed: those are highlights. */
  kind?: MarkKind;
  /** The marked text (empty for ink and sticky notes). */
  ranges: TextRange[];
  /** "#rrggbb" (older records: a colour name). */
  color: HighlightColor;
  comment: string;
  /** The marked text, used to show notes and to re-find the spot. */
  quote: string;
  page: number;
  /** ink: the pen stroke */
  stroke?: InkStroke;
  /** note: where the sticky note sits on its page (page units) */
  at?: { x: number; y: number };
  createdAt: number;
  updatedAt: number;
}

export const kindOf = (a: Annotation): MarkKind => a.kind ?? 'highlight';
export const isTextMark = (a: Annotation) => kindOf(a) === 'highlight' || kindOf(a) === 'underline' || kindOf(a) === 'strike';

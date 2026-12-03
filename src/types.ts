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
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'orange';

/** A stretch of text inside one paragraph (global paragraph index). */
export interface TextRange {
  p: number;
  s: number;
  e: number;
}

export interface Annotation {
  id: string;
  docId: string;
  ranges: TextRange[];
  color: HighlightColor;
  comment: string;
  /** The highlighted text, used to show notes and to re-find the spot. */
  quote: string;
  page: number;
  createdAt: number;
  updatedAt: number;
}

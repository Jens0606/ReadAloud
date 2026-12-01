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
}

export interface PageText {
  /** 1-based page number */
  page: number;
  paragraphs: string[];
  ocr?: boolean;
}

export interface DocText {
  id: string;
  pages: PageText[];
}

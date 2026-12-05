// The kinds of document ReadAloud keeps, and how each is stored.
import type { SourceKind } from '../types';

export const SOURCES: SourceKind[] = ['pdf', 'docx', 'epub', 'text', 'web'];

/** The type of the stored file. Pasted text and web articles are kept as plain text files. */
export const MIME: Record<SourceKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  epub: 'application/epub+zip',
  text: 'text/plain;charset=utf-8',
  web: 'text/plain;charset=utf-8',
};

/** The ending the stored file gets when it leaves the app (in a backup). */
export const EXT: Record<SourceKind, string> = { pdf: '.pdf', docx: '.docx', epub: '.epub', text: '.txt', web: '.txt' };

/** What the library calls each kind. */
export const KIND_LABEL: Record<SourceKind, string> = {
  pdf: 'PDF',
  docx: 'Word',
  epub: 'E-book',
  text: 'Text',
  web: 'Web article',
};

// The library's own logic: folders, searching and ordering. Kept apart from
// the screen so it can be tested.
import { fold } from './search';
import type { LibSort } from './settings';
import type { DocMeta } from './types';

/** What the folder row can show: every document, the ones in no folder, or one folder. */
export type FolderFilter = { kind: 'all' } | { kind: 'none' } | { kind: 'folder'; name: string };

export function inFilter(d: DocMeta, f: FolderFilter): boolean {
  if (f.kind === 'all') return true;
  if (f.kind === 'none') return !d.folder;
  return d.folder === f.name;
}

/** Documents whose title, file name or folder contains every word typed. */
export function searchDocs(docs: DocMeta[], query: string): DocMeta[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return docs;
  return docs.filter((d) => {
    const hay = fold(`${d.title} ${d.fileName} ${d.folder ?? ''}`);
    return words.every((w) => hay.includes(w));
  });
}

const lastUsed = (d: DocMeta) => d.lastOpenedAt ?? d.createdAt;

export function sortDocs(docs: DocMeta[], sort: LibSort): DocMeta[] {
  const out = [...docs];
  const byTitle = (a: DocMeta, b: DocMeta) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
  switch (sort) {
    case 'title':
      return out.sort(byTitle);
    case 'added':
      return out.sort((a, b) => b.createdAt - a.createdAt || byTitle(a, b));
    case 'progress':
      return out.sort((a, b) => a.progress - b.progress || byTitle(a, b));
    default:
      return out.sort((a, b) => lastUsed(b) - lastUsed(a) || byTitle(a, b));
  }
}

/** Documents that were started and not finished, the latest first. */
export function continueReading(docs: DocMeta[], max = 4): DocMeta[] {
  return docs
    .filter((d) => d.lastOpenedAt !== null && d.progress > 0.002 && d.progress < 0.995)
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    .slice(0, max);
}

/** How many documents each folder holds (folders without documents count 0). */
export function folderCounts(docs: DocMeta[], folders: string[]): { name: string; count: number }[] {
  const counts = new Map(folders.map((f) => [f, 0]));
  for (const d of docs) if (d.folder) counts.set(d.folder, (counts.get(d.folder) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count }));
}

/** A folder name as typed, tidied; or why it cannot be used. */
export function folderName(typed: string, existing: string[], renaming?: string): { name: string } | { problem: string } {
  const name = typed.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return { problem: 'Type a name for the folder.' };
  const clash = existing.find((f) => fold(f) === fold(name) && f !== renaming);
  if (clash) return { problem: `There is already a folder called “${clash}”.` };
  return { name };
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  if (n < 100_000) return `${Math.max(1, Math.round(n / 1000))} KB`;
  if (n < 10_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  if (n < 1_000_000_000) return `${Math.round(n / 1_000_000)} MB`;
  return `${(n / 1_000_000_000).toFixed(1)} GB`;
}

/** “today”, “yesterday”, “5 days ago”, or the date. */
export function daysAgo(ts: number, now = Date.now()): string {
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day(now) - day(ts)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 60) return `${days} days ago`;
  return 'on ' + new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

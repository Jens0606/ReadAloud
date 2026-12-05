// Fetches a web page so its article can be read. In the Android app the page
// is fetched by the tablet itself, straight from the site (no service in
// between). A browser does not let one website read another, so on the
// website version this only works for the few sites that allow it.
import { CapacitorHttp } from '@capacitor/core';
import { isApp } from '../platform';
import { SourceError } from './docx';
import { charsetOf, decodeText } from './textfile';

export type Fetched =
  | { kind: 'html'; url: string; html: string }
  | { kind: 'text'; url: string; text: string }
  | { kind: 'file'; url: string; bytes: Uint8Array; mime: string; name: string };

const MAX_PAGE = 12_000_000;
const MAX_FILE = 80_000_000;

/**
 * The web address in what was typed, pasted or shared ("Good read: https://… "),
 * or null when there is none. "example.com/page" gets "https://" put in front.
 */
export function cleanUrl(input: string): string | null {
  const text = input.trim();
  let candidate = /https?:\/\/[^\s<>"']+/i.exec(text)?.[0];
  if (!candidate) {
    if (/\s/.test(text) || !/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(text)) return null;
    candidate = `https://${text}`;
  }
  candidate = candidate.replace(/[)\].,;!?]+$/, '');
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/** Is the whole of this text just a web address (as when a browser shares a page)? */
export function isJustUrl(input: string): boolean {
  const text = input.trim();
  return text !== '' && !/\s/.test(text) && /^https?:\/\//i.test(text) && cleanUrl(text) !== null;
}

function fromBase64(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const header = (headers: Record<string, string> | undefined, name: string): string => {
  for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() === name) return String(v);
  return '';
};

function refuse(status: number): never {
  if (status === 404 || status === 410) throw new SourceError('That page was not found. Please check the address.');
  if (status === 401 || status === 403 || status === 451) {
    throw new SourceError('The site did not hand over this page (it may need signing in, or it turns apps away). You can open the page, copy its text and use “Paste text” instead.');
  }
  if (status === 429) throw new SourceError('The site says it is being asked too often. Please try again in a few minutes.');
  if (status >= 500) throw new SourceError('The site has a problem at the moment. Please try again later.');
  throw new SourceError(`The site answered with an error (${status}).`);
}

const FILE_KINDS: [RegExp, RegExp, string, string][] = [
  [/application\/pdf/i, /\.pdf$/i, 'application/pdf', '.pdf'],
  [/application\/epub\+zip/i, /\.epub$/i, 'application/epub+zip', '.epub'],
  [/wordprocessingml\.document/i, /\.docx$/i, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
];

function sort(url: string, contentType: string, disposition: string, bytes: Uint8Array): Fetched {
  let path = '';
  try { path = decodeURIComponent(new URL(url).pathname); } catch { /* keep empty */ }
  const named = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(disposition)?.[1];
  const isPdf = bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  for (const [type, ext, mime, dot] of FILE_KINDS) {
    if (type.test(contentType) || (dot === '.pdf' && isPdf) || (ext.test(path) && !/html|text\/plain/i.test(contentType))) {
      let name = named ?? path.split('/').pop() ?? '';
      try { name = decodeURIComponent(name); } catch { /* as it is */ }
      if (!ext.test(name)) name = (name || 'document') + dot;
      return { kind: 'file', url, bytes, mime, name };
    }
  }
  if (/^(image|audio|video)\//i.test(contentType) || /zip|octet-stream|msword|excel|powerpoint|spreadsheet|presentation/i.test(contentType)) {
    throw new SourceError('This address is a file, not a page of text. ReadAloud can fetch web articles and links to PDF, Word (.docx) and EPUB files.');
  }
  const text = decodeText(bytes, charsetOf(contentType, bytes));
  if (/text\/plain|text\/markdown/i.test(contentType) && !/^\s*(<!doctype|<html)/i.test(text)) return { kind: 'text', url, text };
  return { kind: 'html', url, html: text };
}

async function fetchInApp(url: string): Promise<Fetched> {
  const headers = {
    Accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.5',
    'Accept-Language': navigator.language || 'en',
    'User-Agent': navigator.userAgent,
  };
  // A quick look at what the address is, so a huge file is not downloaded by accident.
  try {
    const head = await CapacitorHttp.request({ method: 'HEAD', url, headers, connectTimeout: 12_000, readTimeout: 12_000 });
    const size = Number(header(head.headers, 'content-length'));
    const type = header(head.headers, 'content-type');
    if (head.status < 400) {
      if (/^(audio|video)\//i.test(type)) throw new SourceError('This address is a sound or video file, not a page of text.');
      if (size > MAX_FILE) throw new SourceError('This file is too large to fetch here. Download it with the browser and add it with “Add” › “Files”.');
    }
  } catch (e) {
    if (e instanceof SourceError) throw e;
    // Many sites do not answer this kind of question: just fetch the page.
  }
  let res;
  try {
    res = await CapacitorHttp.get({ url, headers, responseType: 'arraybuffer', connectTimeout: 15_000, readTimeout: 45_000 });
  } catch (e) {
    console.warn('[web] fetch failed', e);
    throw new SourceError('That address could not be reached. Please check the address and the internet connection.');
  }
  if (res.status >= 400) refuse(res.status);
  // (an address that answers with data for programs comes back as an object, not as the page's bytes)
  if (res.data && typeof res.data !== 'string') throw new SourceError('This address gives data meant for programs, not a page to read.');
  const bytes = typeof res.data === 'string' ? fromBase64(res.data) : new Uint8Array(0);
  if (bytes.length === 0) throw new SourceError('The site sent back an empty page.');
  const type = header(res.headers, 'content-type');
  if (bytes.length > MAX_PAGE && !/pdf|epub|wordprocessingml/i.test(type) && !/\.(pdf|epub|docx)$/i.test(res.url || url)) {
    throw new SourceError('This page is too large to be an article.');
  }
  return sort(res.url || url, type, header(res.headers, 'content-disposition'), bytes);
}

async function fetchInBrowser(url: string): Promise<Fetched> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'omit', redirect: 'follow', referrerPolicy: 'no-referrer' });
  } catch {
    throw new SourceError('A website is not allowed to fetch pages from other sites, so this works in the ReadAloud Android app but rarely here. On this website: open the page, copy its text and use “Paste text”.');
  }
  if (!res.ok) refuse(res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return sort(res.url || url, res.headers.get('content-type') ?? '', res.headers.get('content-disposition') ?? '', bytes);
}

/** Fetches the address. Throws a SourceError with a plain explanation when that cannot be done. */
export async function fetchPage(address: string): Promise<Fetched> {
  let url = cleanUrl(address);
  if (!url) throw new SourceError('That does not look like a web address. It should look like “https://www.example.com/article”.');
  // The tablet only fetches over a protected connection (https); nearly every site has one.
  if (isApp && /^http:\/\//i.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(url)) url = url.replace(/^http:/i, 'https:');
  return isApp ? fetchInApp(url) : fetchInBrowser(url);
}

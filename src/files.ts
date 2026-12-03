// Saving and sharing files the app creates (exported PDFs, notes).
// On the website this is a normal download; in the Android app the file is
// written through a small native plugin (the WebView cannot download blobs).
import { registerPlugin } from '@capacitor/core';
import { isApp } from './platform';

interface FilesPlugin {
  /** Writes (or appends) base64 data to a file in the app's export cache. */
  write(o: { name: string; data: string; append: boolean }): Promise<{ bytes: number }>;
  /** Copies an export-cache file into the tablet's Downloads/ReadAloud folder. */
  saveToDownloads(o: { name: string; displayName: string; mime: string }): Promise<{ location: string }>;
  /** Opens Android's share sheet for an export-cache file. */
  share(o: { name: string; mime: string; title: string }): Promise<void>;
}

const Files = registerPlugin<FilesPlugin>('ReadAloudFiles');

export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'document';
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Sends the file to the native side in pieces, so large PDFs never become one huge string. */
async function writeNative(name: string, bytes: Uint8Array) {
  const CHUNK = 384 * 1024;
  if (bytes.length === 0) await Files.write({ name, data: '', append: false });
  for (let o = 0; o < bytes.length; o += CHUNK) {
    await Files.write({ name, data: toBase64(bytes.subarray(o, Math.min(bytes.length, o + CHUNK))), append: o > 0 });
  }
}

/** Saves a file where the user can find it. Returns a short description of where it went. */
export async function saveFile(bytes: Uint8Array, fileName: string, mime: string): Promise<string> {
  const name = safeFileName(fileName);
  if (isApp) {
    await writeNative(name, bytes);
    const { location } = await Files.saveToDownloads({ name, displayName: name, mime });
    return location;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'your Downloads folder';
}

/** Opens the share sheet (send to another app, e-mail, Drive…). Falls back to saving. */
export async function shareFile(bytes: Uint8Array, fileName: string, mime: string, title: string): Promise<string | null> {
  const name = safeFileName(fileName);
  if (isApp) {
    await writeNative(name, bytes);
    await Files.share({ name, mime, title });
    return null;
  }
  const file = new File([bytes as BlobPart], name, { type: mime });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title });
      return null;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null;
    }
  }
  return saveFile(bytes, fileName, mime);
}

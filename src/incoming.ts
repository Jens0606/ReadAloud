// What is handed to ReadAloud from outside. In the Android app: a file opened
// with "Open with ReadAloud", or files, text or a web address sent with
// "Share". Everywhere: files, links or text dragged onto the app from another
// window (or from another app in split-screen view).
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isApp } from './platform';

export interface Incoming {
  files: File[];
  /** shared words, or a web address */
  text?: string;
  /** what the sharing app called it (a page title, an e-mail subject) */
  subject?: string;
  /** files the other app offered but that could not be read */
  failed: number;
  /** go straight into the document when it is a single one (a share does; something dropped onto the library does not) */
  open: boolean;
}

interface NativeFile { path: string; name?: string; mime?: string; size?: number }
interface NativeBatch { files?: NativeFile[]; text?: string; subject?: string; failed?: number }
interface IncomingPlugin {
  take(): Promise<{ batches: NativeBatch[] }>;
  done(o: { paths: string[] }): Promise<void>;
  addListener(event: 'incoming', fn: () => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<IncomingPlugin>('ReadAloudIncoming');

let consumer: ((item: Incoming) => void) | null = null;
const waiting: Incoming[] = [];
let onArrive: (() => void) | null = null;
let pulling: Promise<void> = Promise.resolve();

function deliver(item: Incoming) {
  if (item.files.length === 0 && !item.text?.trim() && item.failed === 0) return;
  waiting.push(item);
  onArrive?.();
  flush();
}

function flush() {
  while (consumer && waiting.length) consumer(waiting.shift()!);
}

async function pull() {
  const { batches } = await Native.take();
  for (const b of batches ?? []) {
    const files: File[] = [];
    let failed = b.failed ?? 0;
    for (const f of b.files ?? []) {
      try {
        // The copy sits in the app's own storage; the screen layer reads it from there.
        const res = await fetch(Capacitor.convertFileSrc(f.path));
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        files.push(new File([blob], f.name || 'document', { type: f.mime || '' }));
      } catch (e) {
        console.warn('[incoming] a received file could not be read', e);
        failed++;
      }
    }
    Native.done({ paths: (b.files ?? []).map((f) => f.path) }).catch(() => {});
    deliver({ files, text: b.text, subject: b.subject, failed, open: true });
  }
}

const READING = /^#\/read\//;

/**
 * Files, a link or text dragged onto the app from somewhere else are taken
 * like a share. Without this a browser would leave the app and show the
 * dropped file instead.
 */
function initDrops() {
  // A drag that started inside the app (selected words being moved) is not something handed over.
  let own = false;
  window.addEventListener('dragstart', () => { own = true; });
  window.addEventListener('dragend', () => { own = false; });
  // Text can still be dropped into a box that is there for typing.
  const box = (e: DragEvent) => e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"]');
  window.addEventListener('dragover', (e) => { if (!own && !box(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    const data = e.dataTransfer;
    if (own || !data || box(e)) return;
    e.preventDefault();
    const files = Array.from(data.files);
    const link = data.getData('text/uri-list').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'));
    const text = files.length ? undefined : link || data.getData('text/plain');
    // Dropped onto a document that is being read: the new one is opened. Onto the library: it is added.
    deliver({ files, text, failed: 0, open: READING.test(location.hash) });
  });
}

/** Starts listening. `arrived` is called when something comes in (the library then needs to be on screen). */
export function initIncoming(arrived: () => void) {
  onArrive = arrived;
  initDrops();
  if (!isApp) return;
  const run = () => { pulling = pulling.then(pull).catch((e) => console.warn('[incoming]', e)); };
  Native.addListener('incoming', run).catch((e) => console.warn('[incoming] not available', e));
  run();
}

/**
 * The library takes what comes in while it is on screen (and what was waiting
 * for it). Any other screen sets this to null, so that things wait for the library.
 */
export function setIncomingConsumer(fn: ((item: Incoming) => void) | null) {
  consumer = fn;
  flush();
}

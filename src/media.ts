// Play, pause and skip from outside the app: the lock screen, the
// notification and headphone buttons. In the Android app this is a small
// native service (PlaybackService.java) that also keeps reading going when the
// screen is off; on the website it is the browser's own media controls.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isApp } from './platform';

/** next / prev: a chapter on; forward / back: about 30 seconds */
export type MediaAction = 'play' | 'pause' | 'next' | 'prev' | 'forward' | 'back';

interface MediaPlugin {
  update(o: { title: string; subtitle: string; playing: boolean }): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'mediaAction', fn: (e: { action: MediaAction }) => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<MediaPlugin>('ReadAloudMedia');

const WEB_ACTIONS: [MediaSessionAction, MediaAction][] = [
  ['play', 'play'], ['pause', 'pause'], ['previoustrack', 'prev'], ['nexttrack', 'next'],
  ['seekbackward', 'back'], ['seekforward', 'forward'],
];

export class MediaControls {
  private listener: Promise<PluginListenerHandle> | null = null;
  private shown = '';
  private started = false;

  constructor(private on: (action: MediaAction) => void) {}

  /** Shows the controls, or brings them up to date. They appear with the first play. */
  update(title: string, subtitle: string, playing: boolean) {
    if (!this.started && !playing) return;
    const key = `${title}\n${subtitle}\n${playing}`;
    if (key === this.shown) return;
    this.shown = key;
    if (isApp) {
      if (!this.started) this.listener = Native.addListener('mediaAction', (e) => this.on(e.action));
      this.started = true;
      Native.update({ title, subtitle, playing }).catch(() => {});
      return;
    }
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!this.started) {
      for (const [web, action] of WEB_ACTIONS) {
        try { ms.setActionHandler(web, () => this.on(action)); } catch { /* not supported by this browser */ }
      }
    }
    this.started = true;
    try {
      ms.metadata = new MediaMetadata({ title, artist: subtitle, album: 'ReadAloud' });
      ms.playbackState = playing ? 'playing' : 'paused';
    } catch { /* ignore */ }
  }

  /** Takes the controls away (the document was closed). */
  stop() {
    if (!this.started) return;
    this.started = false;
    this.shown = '';
    if (isApp) {
      this.listener?.then((l) => l.remove()).catch(() => {});
      this.listener = null;
      Native.stop().catch(() => {});
      return;
    }
    if (!('mediaSession' in navigator)) return;
    for (const [web] of WEB_ACTIONS) {
      try { navigator.mediaSession.setActionHandler(web, null); } catch { /* ignore */ }
    }
    navigator.mediaSession.metadata = null;
  }
}

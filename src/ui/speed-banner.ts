// A line at the top of the library, shown once when the tablet is putting
// ReadAloud to sleep in the background, which makes audio preparation many
// times slower. One tap opens the system's own question.
import { isApp } from '../platform';
import { settings, updateSettings } from '../settings';
import { Prep } from '../tts/native-plugin';
import { h } from './dom';

export function speedBanner(): HTMLElement {
  const el = h('div', { class: 'update-banner', hidden: true, role: 'status' });
  if (!isApp) return el;
  const check = async () => {
    if (settings().bgNoticeDismissed) { el.hidden = true; return; }
    try {
      const d = await Prep.device();
      if (d.unrestricted !== false) { el.hidden = true; return; }
      const fix = h('button', { class: 'btn primary small', type: 'button' }, 'Fix this');
      fix.onclick = () => { Prep.requestUnrestricted().catch(() => {}); };
      const later = h('button', { class: 'btn small', type: 'button' }, 'Not now');
      later.onclick = () => { updateSettings({ bgNoticeDismissed: true }); el.hidden = true; };
      el.replaceChildren(
        h('div', { class: 'update-text' },
          h('strong', {}, 'Audio preparation is being slowed down.'),
          h('small', {}, 'The tablet puts apps to sleep to save battery. Tap “Fix this” and choose Allow, and preparing a book can be many times faster.')),
        h('div', { class: 'update-actions' }, later, fix));
      el.hidden = false;
    } catch {
      el.hidden = true;
    }
  };
  void check();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && el.isConnected) void check(); });
  return el;
}

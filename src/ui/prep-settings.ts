// Settings for preparing audio in the background (shown in the reader's
// settings and from the library).
import { isApp } from '../platform';
import { settings, updateSettings, type Effort } from '../settings';
import { Prep } from '../tts/native-plugin';
import { preparer } from '../tts/preparer';
import { h } from './dom';
import { openSheet } from './sheet';

const EFFORTS: { id: Effort; title: string; desc: string }[] = [
  { id: 'gentle', title: 'Gentle', desc: 'Coolest and quietest; takes the longest. Good while you are using the tablet for other things.' },
  { id: 'balanced', title: 'Balanced (recommended)', desc: 'About half of the tablet’s power, with short breathers.' },
  { id: 'fast', title: 'Fast', desc: 'Nearly all of the tablet’s power, making two sentences at once. Quickest, but the tablet gets warm; best while charging. It slows down by itself if the tablet gets too warm.' },
];

export function prepSettingsSection(): HTMLElement {
  const section = h('section', {}, h('h3', {}, 'Preparing audio in the background'));
  for (const e of EFFORTS) {
    const input = h('input', { type: 'radio', name: 'effort', value: e.id, checked: settings().effort === e.id });
    input.onchange = () => {
      if (!input.checked) return;
      updateSettings({ effort: e.id });
      preparer.applyEffort();
    };
    section.append(h('label', { class: 'radio-row' }, input, h('span', {}, h('strong', {}, e.title), h('small', {}, e.desc))));
  }
  if (isApp) section.append(backgroundBox());
  const charging = h('input', { type: 'checkbox', class: 'switch', checked: settings().prepOnlyCharging });
  charging.onchange = () => {
    updateSettings({ prepOnlyCharging: charging.checked });
    preparer.applyEffort();
  };
  const auto = h('input', { type: 'checkbox', class: 'switch', checked: settings().autoPrepare });
  auto.onchange = () => updateSettings({ autoPrepare: auto.checked });
  if (isApp) section.append(h('label', { class: 'toggle-row' }, h('span', {}, 'Only prepare while the tablet is charging'), charging));
  section.append(
    h('label', { class: 'toggle-row' }, h('span', {}, 'Prepare the audio of new documents automatically'), auto),
    h('p', { class: 'hint' }, isApp
      ? 'Audio is saved sentence by sentence as it is made, so nothing is lost if the app closes: it carries on where it stopped. Preparation keeps running with the screen off (see the notification), and slows down or pauses by itself if the tablet gets warm or the battery runs low.'
      : 'Audio is saved sentence by sentence as it is made, so it carries on where it stopped. On the website it only runs while this page is open; the Android app can also prepare with the screen off.'),
  );
  return section;
}

export function versionLine(): HTMLElement {
  return h('p', { class: 'hint version' }, `ReadAloud ${isApp ? 'app' : 'website'} · version ${import.meta.env.VITE_BUILD ?? 'dev'}`);
}

export function openPrepSettings() {
  openSheet('Audio preparation', h('div', { class: 'settings' }, prepSettingsSection(), versionLine()));
}

/**
 * Android slows or freezes apps that run with the screen off unless they are
 * allowed to run freely. This shows whether ReadAloud is, and asks (with the
 * system's own question) when it is not.
 */
function backgroundBox(): HTMLElement {
  const box = h('div', { class: 'bg-run' });
  const show = async () => {
    try {
      const d = await Prep.device();
      const rows: HTMLElement[] = [];
      if (d.unrestricted === false) {
        const ask = h('button', { class: 'btn primary', type: 'button' }, 'Let ReadAloud run freely');
        ask.onclick = () => { Prep.requestUnrestricted().catch(() => {}); };
        rows.push(
          h('p', {}, h('strong', {}, 'Preparing is being slowed down. '), 'The tablet puts apps to sleep to save battery, which makes audio preparation many times slower, especially with the screen off. Tap the button and choose Allow.'),
          ask,
        );
      } else if (d.unrestricted) {
        rows.push(h('p', { class: 'hint' }, '✓ ReadAloud is allowed to run freely in the background.'));
      }
      if (d.powerSave) rows.push(h('p', {}, h('strong', {}, 'Battery saver is on. '), 'It slows the whole tablet. Turn it off in the tablet’s Settings → Battery for faster preparation.'));
      box.replaceChildren(...rows);
    } catch {
      box.replaceChildren();
    }
  };
  void show();
  // Coming back from the system's question (or from the tablet's settings) updates the box.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && box.isConnected) void show(); });
  return box;
}

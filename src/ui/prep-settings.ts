// Settings for preparing audio in the background (shown in the reader's
// settings and from the library).
import { isApp } from '../platform';
import { settings, updateSettings, type Effort } from '../settings';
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

import { settings, updateSettings } from '../settings';
import type { Narrator } from '../speech';
import { groupVoices, loadVoices, speechSupported, voiceLabel } from '../voices';
import { h } from './dom';
import { openPopover, openSheet } from './sheet';

export const RATE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function formatRate(r: number): string {
  return (Math.round(r * 100) / 100).toString() + '×';
}

export function openSpeed(anchor: HTMLElement, rate: number, onChange: (r: number) => void) {
  const label = h('div', { class: 'speed-value' }, formatRate(rate));
  const slider = h('input', { type: 'range', min: 0.5, max: 3, step: 0.05, value: rate, 'aria-label': 'Speed', class: 'speed-slider' });
  const chips = h('div', { class: 'chips' });
  const set = (r: number) => {
    r = Math.min(3, Math.max(0.5, Math.round(r * 100) / 100));
    label.textContent = formatRate(r);
    slider.value = String(r);
    chips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === r));
    onChange(r);
  };
  for (const r of RATE_PRESETS) {
    chips.append(h('button', { type: 'button', class: 'chip' + (r === rate ? ' on' : ''), 'data-r': r, onclick: () => set(r) }, formatRate(r)));
  }
  // Apply when the finger lifts, so speech restarts once rather than on every tick.
  slider.oninput = () => (label.textContent = formatRate(Number(slider.value)));
  slider.onchange = () => set(Number(slider.value));
  openPopover(anchor, h('div', { class: 'speed-pop' }, h('div', { class: 'speed-title' }, 'Reading speed'), label, slider, chips));
}

export async function openSettings(narrator: Narrator) {
  const body = h('div', { class: 'settings' });

  // ----- Voice -----
  const voiceSection = h('section', {}, h('h3', {}, 'Voice'));
  const select = h('select', { class: 'select', 'aria-label': 'Voice' });
  const voiceInfo = h('p', { class: 'hint' });
  const testBtn = h('button', { class: 'btn', type: 'button' }, 'Test voice');
  voiceSection.append(select, h('div', { class: 'row' }, testBtn), voiceInfo);

  const describe = () => {
    const v = narrator.voice;
    if (!v) { voiceInfo.textContent = ''; return; }
    const parts = [`${v.name} · ${v.lang}`];
    parts.push(v.localService ? 'Runs on this tablet.' : 'Online voice: the text being read is sent to the voice provider (e.g. Google). Choose an on-device voice for confidential documents.');
    if (narrator.wordBoundaries) parts.push('This voice supports word-by-word highlighting.');
    voiceInfo.textContent = parts.join(' ');
  };

  const fill = (voices: SpeechSynthesisVoice[]) => {
    select.replaceChildren();
    if (voices.length === 0) {
      select.append(h('option', { value: '' }, speechSupported() ? 'No voices found' : 'Speech not supported in this browser'));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const g of groupVoices(voices)) {
      const og = h('optgroup', { label: `${g.label} (${g.voices.length})` });
      for (const v of g.voices) og.append(h('option', { value: v.voiceURI }, voiceLabel(v)));
      select.append(og);
    }
    if (narrator.voice) select.value = narrator.voice.voiceURI;
    describe();
  };

  select.onchange = () => {
    const v = speechSynthesis.getVoices().find((x) => x.voiceURI === select.value) ?? null;
    narrator.setVoice(v);
    updateSettings({ voiceURI: v?.voiceURI ?? null });
    describe();
  };
  testBtn.onclick = () => {
    if (narrator.playing) return; // don't interrupt the book
    const u = new SpeechSynthesisUtterance('Hello! This is how I will read your documents.');
    if (narrator.voice) { u.voice = narrator.voice; u.lang = narrator.voice.lang; }
    u.rate = narrator.rate;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  };

  fill(await loadVoices());
  const onVoices = () => fill(speechSynthesis.getVoices());
  if (speechSupported()) speechSynthesis.addEventListener('voiceschanged', onVoices);

  // ----- Follow along -----
  const follow = h('input', { type: 'checkbox', class: 'switch', checked: settings().autoScroll });
  follow.onchange = () => {
    updateSettings({ autoScroll: follow.checked });
    document.querySelector('.player [aria-label^="Follow"]')?.setAttribute('aria-pressed', String(follow.checked));
  };
  const followSection = h('section', {},
    h('h3', {}, 'Reading'),
    h('label', { class: 'toggle-row' }, h('span', {}, 'Follow along (scroll automatically to the sentence being read)'), follow),
  );

  // ----- Help -----
  const help = h('section', { class: 'help' },
    h('h3', {}, 'Getting more voices'),
    h('p', {}, 'ReadAloud uses the voices installed on your tablet. To add voices or switch between Samsung and Google voices:'),
    h('ol', {},
      h('li', {}, 'Open the Android ', h('strong', {}, 'Settings'), ' app.'),
      h('li', {}, 'Go to ', h('strong', {}, 'General management → Text-to-speech output'), '.'),
      h('li', {}, 'Under ', h('strong', {}, 'Preferred engine'), ' choose ', h('strong', {}, 'Samsung text-to-speech engine'), ' or ', h('strong', {}, 'Speech Recognition and Synthesis from Google'), '.'),
      h('li', {}, 'Tap the ', h('strong', {}, '⚙ gear'), ' next to the engine, then ', h('strong', {}, 'Install voice data'), ' and download the voices you like.'),
      h('li', {}, 'Close ReadAloud completely (swipe it away from recent apps) and open it again so the new voices appear here.'),
    ),
    h('p', { class: 'hint' }, 'Chrome usually lists the voices of the engine chosen as “Preferred engine”, so switch engines there to try both Samsung and Google voices.'),
  );

  body.append(voiceSection, followSection, help);
  openSheet('Reading settings', body, () => {
    if (speechSupported()) speechSynthesis.removeEventListener('voiceschanged', onVoices);
  });
}

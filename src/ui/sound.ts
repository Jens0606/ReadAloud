// The Sound sheet: background alpha waves and classical music, and the volume of
// the reading voice, each with its own slider.
import { ambient } from '../music/ambient';
import { scores } from '../music/scores';
import { settings, updateSettings } from '../settings';
import { h, icon, toast } from './dom';
import { openSheet } from './sheet';

function slider(label: string, value: number, apply: (v: number) => void): HTMLElement {
  const input = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value, class: 'speed-slider', 'aria-label': label });
  input.oninput = () => apply(Number(input.value));
  return h('label', { class: 'vol-row' }, h('span', { class: 'vol-label' }, icon('volume'), label), input);
}

export function openSound(): HTMLDialogElement {
  const body = h('div', { class: 'settings sound' });

  // ----- play / pause -----
  const play = h('button', { type: 'button', class: 'btn primary big sound-play' });
  const state = h('p', { class: 'hint sound-state' });
  const showPlay = () => {
    play.textContent = ambient.playing ? 'Pause background sound' : 'Play background sound';
    play.setAttribute('aria-pressed', String(ambient.playing));
    state.textContent = ambient.preparing
      ? 'Getting the music ready… this takes a few seconds the first time.'
      : ambient.playing ? (settings().musicAlpha || settings().musicClassical ? 'Playing. It carries on while you read, and with the screen off.' : 'Playing, but nothing below is switched on yet.') : '';
  };
  play.onclick = () => {
    const s = settings();
    if (!ambient.playing && !s.musicAlpha && !s.musicClassical) return toast('Switch on alpha waves or classical music first.', 3500, 'sound');
    ambient.toggle();
    showPlay();
  };
  const off = ambient.onChange(showPlay);
  showPlay();
  body.append(h('section', {}, play, state));

  // ----- alpha waves -----
  const alpha = h('section', {}, h('h3', {}, 'Alpha waves'));
  const alphaOn = h('input', { type: 'checkbox', class: 'switch', checked: settings().musicAlpha });
  alphaOn.onchange = () => { updateSettings({ musicAlpha: alphaOn.checked }); };
  alpha.append(
    h('label', { class: 'toggle-row' }, h('span', {}, 'Alpha waves'), alphaOn),
    slider('Alpha waves volume', settings().alphaVolume, (v) => updateSettings({ alphaVolume: v })),
  );
  const styles = h('div', { class: 'chips' });
  const styleNote = h('p', { class: 'hint' });
  const drawStyle = () => {
    const st = settings().alphaStyle;
    styles.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.style === st));
    styleNote.textContent = st === 'binaural'
      ? 'A slightly different tone in each ear; together they make a steady 10-per-second beat. This only works with headphones.'
      : 'One tone that swells and fades 10 times a second. Works through the tablet’s speakers too.';
  };
  for (const [id, label] of [['binaural', 'Headphones'], ['pulse', 'Speakers']] as const) {
    styles.append(h('button', { type: 'button', class: 'chip', 'data-style': id, onclick: () => { updateSettings({ alphaStyle: id }); drawStyle(); } }, label));
  }
  drawStyle();
  alpha.append(styles, styleNote, h('p', { class: 'hint' }, 'Alpha waves are a calm 10-beats-a-second sound that many people find helps them concentrate. How much it helps differs from person to person. It is not a medical treatment.'));
  body.append(alpha);

  // ----- classical -----
  const classical = h('section', {}, h('h3', {}, 'Classical music'));
  const classicalOn = h('input', { type: 'checkbox', class: 'switch', checked: settings().musicClassical });
  classicalOn.onchange = () => { updateSettings({ musicClassical: classicalOn.checked }); };
  classical.append(
    h('label', { class: 'toggle-row' }, h('span', {}, 'Classical music'), classicalOn),
    slider('Classical music volume', settings().classicalVolume, (v) => updateSettings({ classicalVolume: v })),
  );
  const pieces = h('div', { class: 'chips' });
  const pieceNote = h('p', { class: 'hint' });
  const drawPiece = () => {
    const cur = settings().classicalPiece;
    pieces.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.piece === cur));
    const sc = scores().find((x) => x.id === cur);
    pieceNote.textContent = sc ? `${sc.title} – ${sc.composer}. ${sc.about}` : 'All the pieces, one after the other.';
  };
  const choose = (id: string, label: string) => pieces.append(h('button', { type: 'button', class: 'chip', 'data-piece': id, onclick: () => { updateSettings({ classicalPiece: id }); drawPiece(); } }, label));
  choose('all', 'All');
  for (const sc of scores()) choose(sc.id, sc.title);
  drawPiece();
  classical.append(pieces, pieceNote, h('p', { class: 'hint' }, 'These are old, copyright-free pieces (Bach, Pachelbel, Satie) played by the app itself in a simplified, quiet version, so they need no internet. Use both switches for classical music with alpha waves underneath.'));
  body.append(classical);

  // ----- the reading voice -----
  body.append(h('section', {}, h('h3', {}, 'Reading voice'),
    slider('Reading voice volume', settings().voiceVolume, (v) => updateSettings({ voiceVolume: v })),
    h('p', { class: 'hint' }, 'Set the voice and the background sound against each other until you can hear both comfortably. The tablet’s own volume buttons still change everything.')));

  const d = openSheet('Sound', body, off);
  return d;
}

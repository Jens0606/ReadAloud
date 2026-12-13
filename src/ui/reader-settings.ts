import { settings, updateSettings } from '../settings';
import { logSpeech, speakTest, speechLog, type Narrator, type NarratorLike } from '../speech';
import type { EngineKind } from '../settings';
import type { PiperNarrator } from '../tts/piper-narrator';
import { builtinVoiceList } from './voice-setup';
import * as builtinModule from '../tts/builtin';
import { isApp } from '../platform';
import { prepSettingsSection, versionLine } from './prep-settings';
import { nativeVoiceLabel, nativeVoices, openVoiceInstall, type NativeNarrator } from '../tts/native-narrator';
import { fixesSection } from './pronounce';

/** What the settings sheet can control in the reader. */
export interface ReaderControls {
  device: Narrator;
  builtin: PiperNarrator;
  native: NativeNarrator | null;
  narrator: NarratorLike;
  setEngine(kind: EngineKind): void;
  setBuiltinVoice(id: string): void;
}
import { groupVoices, loadVoices, speechSupported, voiceLabel } from '../voices';
import { toast } from './dom';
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

export async function openSettings(ctrl: ReaderControls, focusTrouble = false) {
  const narrator = ctrl.device;
  const body = h('div', { class: 'settings' });

  // ----- Engine choice -----
  const engineSection = h('section', {}, h('h3', {}, 'Reading voice'));
  const radio = (kind: EngineKind, title: string, desc: string) => {
    const input = h('input', { type: 'radio', name: 'engine', value: kind, checked: settings().engine === kind });
    input.onchange = () => { if (input.checked) { ctrl.setEngine(kind); showEngine(); } };
    return h('label', { class: 'radio-row' }, input, h('span', {}, h('strong', {}, title), h('small', {}, desc)));
  };
  if (isApp) {
    engineSection.append(
      radio('native', 'Tablet voices (recommended)', 'Your tablet’s own speech engine. Starts instantly and works offline.'),
      radio('builtin', 'Natural voices', 'More human-sounding voices that come with ReadAloud, but each sentence takes a moment to prepare.'),
    );
  } else {
    engineSection.append(
      radio('builtin', 'Built-in voices (recommended)', 'Natural voices that come with ReadAloud. Work on any tablet, offline, and keep reading with the screen off.'),
      radio('device', 'Tablet voices', 'The text-to-speech voices installed on your tablet (Samsung / Google). On some Samsung tablets these do not work in Chrome.'),
    );
  }

  // ----- Tablet speech engine (Android app) -----
  const nativeSection = h('section', {}, h('h3', {}, 'Tablet voice'));
  if (isApp && ctrl.native) {
    const nat = ctrl.native;
    const sel = h('select', { class: 'select', 'aria-label': 'Tablet voice' });
    const fillNative = async () => {
      const voices = await nativeVoices(true);
      sel.replaceChildren(h('option', { value: '' }, 'Tablet default voice'));
      for (const g of groupVoices(voices as unknown as SpeechSynthesisVoice[])) {
        const og = h('optgroup', { label: `${g.label} (${g.voices.length})` });
        for (const v of g.voices) og.append(h('option', { value: v.name }, nativeVoiceLabel(v as any)));
        sel.append(og);
      }
      sel.value = nat.voiceName ?? '';
    };
    sel.onchange = () => {
      const name = sel.value || null;
      nat.setVoice(name);
      updateSettings({ nativeVoice: name });
    };
    const test = h('button', { class: 'btn', type: 'button' }, 'Test voice');
    test.onclick = async () => {
      if (ctrl.narrator.playing) return toast('Pause the reading first to test a voice.');
      const { TextToSpeech } = await import('@capacitor-community/text-to-speech');
      const voices = await nativeVoices();
      const i = nat.voiceName ? voices.findIndex((v) => v.name === nat.voiceName) : -1;
      TextToSpeech.speak({ text: 'Hello! This is how I will read your documents.', lang: i >= 0 ? voices[i].lang : 'en-GB', voice: i >= 0 ? i : undefined, rate: nat.rate })
        .catch((e) => toast(`The voice did not work: ${e?.message ?? e}`));
    };
    const more = h('button', { class: 'btn', type: 'button' }, 'Install more voices');
    more.onclick = () => openVoiceInstall();
    nativeSection.append(sel, h('div', { class: 'row' }, test, more),
      h('p', { class: 'hint' }, 'Voices marked “online” need internet and send the text being read to the voice provider (e.g. Google). Choose another voice for confidential documents. “Install more voices” opens the Android voice settings, where you can download more (for example English (UK) or English (South Africa)). Come back here afterwards.'));
    await fillNative();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fillNative(); });
  }
  const builtinSection = h('section', {}, h('h3', {}, 'Built-in voices'));
  builtinSection.append(await builtinVoiceList((id) => ctrl.setBuiltinVoice(id)));
  const { engine } = builtinModule;
  if (engine.backend && engine.rtf !== null) {
    const fast = engine.rtf < 0.8;
    const where = engine.backend === 'webgpu' ? 'graphics chip' : `processor (${engine.threads} core${engine.threads === 1 ? '' : 's'})`;
    builtinSection.append(h('p', { class: fast ? 'hint' : 'warn' },
      `Natural voices are running on this tablet’s ${where}, `
      + `${fast ? 'fast enough for smooth reading' : 'which is slower than real time, so there may be pauses between sentences. Light voices are smoother on this tablet'}`
      + ` (speed score ${(1 / engine.rtf).toFixed(1)}×).`));
  }
  builtinSection.append(h('p', { class: 'hint' }, 'Each voice is downloaded once and stored on this tablet.'));


  // ----- Device voice -----
  const voiceSection = h('section', {}, h('h3', {}, 'Tablet voice'));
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
  testBtn.onclick = async () => {
    if (ctrl.narrator.playing) return toast('Pause the reading first to test a voice.');
    testBtn.disabled = true;
    const r = await speakTest('Hello! This is how I will read your documents.', narrator.voice, 'voice', narrator.rate);
    testBtn.disabled = false;
    if (!r.ok) toast(`That voice did not work (${r.error}). See “Voice not working?” below.`, 6000);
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

  const pageNums = h('input', { type: 'checkbox', class: 'switch', checked: settings().showPageNumbers, 'aria-label': 'Show page numbers in the text view' });
  pageNums.onchange = () => updateSettings({ showPageNumbers: pageNums.checked });
  const pageNumsRow = h('label', { class: 'toggle-row' },
    h('span', {}, h('strong', {}, 'Page numbers in the text view'), h('small', {}, 'Off: the text runs on from heading to heading, like a book without page numbers, and the book’s name printed on every page is not shown. On: each page starts with “Page 12”, and those printed lines are shown.')),
    pageNums);
  followSection.append(pageNumsRow);

  // ----- What the voice leaves out -----
  type SkipKey = 'skipFootnotes' | 'skipTables' | 'skipCitations' | 'skipContents' | 'skipRunning';
  const skipRow = (key: SkipKey, title: string, desc: string) => {
    const box = h('input', { type: 'checkbox', class: 'switch', checked: settings()[key], 'aria-label': `Leave out ${title.toLowerCase()}` });
    box.onchange = () => updateSettings({ [key]: box.checked });
    return h('label', { class: 'toggle-row' }, h('span', {}, h('strong', {}, title), h('small', {}, desc)), box);
  };
  const skipSection = h('section', { class: 'leave-out' },
    h('h3', {}, 'Leave out when reading aloud'),
    skipRow('skipFootnotes', 'Footnotes and references', 'The notes at the bottom of a page, the small note numbers in the text, and the list of sources at the end.'),
    skipRow('skipTables', 'Tables and figure captions', 'Rows of figures, and lines such as “Figure 2: …” or “Source: …”.'),
    skipRow('skipCitations', 'References in brackets', 'For example (Smith, 2020), [12] or (see Table 3.2) in the middle of a sentence.'),
    skipRow('skipRunning', 'Page numbers and repeated headings', 'The page number, and the book or chapter name printed at the top or bottom of every page.'),
    skipRow('skipContents', 'Contents and index pages', 'Lists of headings with page numbers.'),
    h('p', { class: 'hint' }, 'These parts stay on the page; the voice just steps over them. In the text view they are shown in grey. To hear one anyway, tap it and choose “Read from here”.'
      + (isApp ? ' If you prepared the audio for a document, changing these only re-makes the sentences that are affected.' : '')),
  );

  // ----- Troubleshooting -----
  const results = h('div', { class: 'test-results' });
  const runBtn = h('button', { class: 'btn primary', type: 'button' }, 'Run speech test');
  const copyBtn = h('button', { class: 'btn', type: 'button' }, 'Copy report');
  runBtn.onclick = async () => {
    if (ctrl.narrator.playing) ctrl.narrator.pause();
    runBtn.disabled = true;
    results.replaceChildren(h('p', {}, 'Testing… you should hear two short phrases.'));
    const voices = speechSynthesis.getVoices();
    const lines: [string, string][] = [];
    lines.push(['Voices found', String(voices.length)]);
    const plain = await speakTest('Testing one, two, three.', null, 'plain');
    lines.push(['Tablet default voice', plain.ok ? `✅ works${plain.boundaries ? ' (word highlighting supported)' : ''}` : `❌ failed: ${plain.error}`]);
    if (narrator.voice) {
      const chosen = await speakTest('And this is the voice you chose.', narrator.voice, 'voice');
      lines.push([`Chosen voice: ${narrator.voice.name}`, chosen.ok ? `✅ works${chosen.boundaries ? ' (word highlighting supported)' : ''}` : `❌ failed: ${chosen.error}`]);
    }
    lines.push(['Browser', navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')]);
    results.replaceChildren(h('dl', {}, ...lines.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
    if (!plain.ok) {
      results.append(h('p', { class: 'warn' }, 'Your tablet’s speech engine is not answering Chrome. Switch to “Built-in voices” at the top of this panel — they do not need the tablet’s speech engine.'));
    }
    runBtn.disabled = false;
  };
  copyBtn.onclick = async () => {
    const v = speechSynthesis.getVoices();
    const report = [
      'ReadAloud speech report',
      navigator.userAgent,
      `voices (${v.length}): ` + v.slice(0, 40).map((x) => `${x.name} [${x.lang}${x.localService ? '' : ', online'}]`).join('; '),
      `chosen: ${narrator.voice?.name ?? '-'} mode=${narrator.mode}`,
      ...speechLog,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(report);
      toast('Report copied. You can paste it into a message.');
    } catch {
      results.replaceChildren(h('textarea', { class: 'report', readonly: true }, report));
    }
  };
  logSpeech('settings opened');
  const trouble = h('section', { class: 'help' },
    h('h3', {}, 'Voice not working?'),
    h('p', {}, 'On newer Samsung tablets, Samsung’s own voices can only be used by Samsung apps, not by Chrome. Use Google’s voice engine instead:'),
    h('ol', {},
      h('li', {}, 'Open the Android ', h('strong', {}, 'Settings'), ' app (the grey gear on your home screen).'),
      h('li', {}, 'Tap ', h('strong', {}, 'General management'), ', then ', h('strong', {}, 'Text-to-speech'), ' (on some tablets: ', h('strong', {}, 'Text-to-speech output'), ').'),
      h('li', {}, 'Tap ', h('strong', {}, 'Preferred engine'), ' and choose ', h('strong', {}, 'Speech Recognition and Synthesis from Google'), ' (sometimes just called ', h('strong', {}, 'Google'), ').'),
      h('li', {}, 'If Google is not in the list, install it from the Play Store: ',
        h('a', { href: 'https://play.google.com/store/apps/details?id=com.google.android.tts', target: '_blank', rel: 'noopener' }, 'Speech Recognition & Synthesis from Google'), ', then repeat step 3.'),
      h('li', {}, 'Close Chrome or ReadAloud completely (open recent apps and swipe it away), open it again and tap ', h('strong', {}, 'Run speech test'), '.'),
    ),
    h('div', { class: 'row' }, runBtn, copyBtn),
    results,
  );

  // ----- Help -----
  const help = h('section', { class: 'help' },
    h('h3', {}, 'Getting more voices'),
    h('p', {}, 'ReadAloud uses the voices installed on your tablet. To add voices or switch between Samsung and Google voices:'),
    h('ol', {},
      h('li', {}, 'Open the Android ', h('strong', {}, 'Settings'), ' app.'),
      h('li', {}, 'Go to ', h('strong', {}, 'General management → Text-to-speech'), '.'),
      h('li', {}, 'Make sure ', h('strong', {}, 'Preferred engine'), ' is ', h('strong', {}, 'Speech Recognition and Synthesis from Google'), '.'),
      h('li', {}, 'Tap the small ', h('strong', {}, '⚙ gear'), ' right next to the engine name, then ', h('strong', {}, 'Install voice data'), ' and download the voices you like (e.g. English (South Africa)).'),
      h('li', {}, 'Close ReadAloud completely (swipe it away from recent apps) and open it again so the new voices appear here.'),
    ),
    h('p', { class: 'hint' }, 'Samsung voices may appear in the list but are blocked for Chrome on newer Samsung software. If one fails, ReadAloud automatically falls back to your tablet’s default voice.'),
  );

  const prepSection = prepSettingsSection();
  const deviceParts = isApp ? [] : [voiceSection, trouble, help];
  if (isApp) [voiceSection, trouble, help].forEach((p) => (p.hidden = true));
  const showEngine = () => {
    nativeSection.hidden = !(isApp && settings().engine === 'native');
    const dev = settings().engine === 'device';
    builtinSection.hidden = settings().engine !== 'builtin';
    prepSection.hidden = settings().engine !== 'builtin';
    deviceParts.forEach((p) => (p.hidden = !dev));
  };
  showEngine();
  body.append(engineSection, nativeSection, builtinSection, prepSection, voiceSection, trouble, followSection, skipSection, fixesSection(), help);
  body.append(versionLine());
  openSheet('Reading settings', body, () => {
    if (speechSupported()) speechSynthesis.removeEventListener('voiceschanged', onVoices);
  });
  if (focusTrouble) requestAnimationFrame(() => (settings().engine === 'device' ? trouble : engineSection).scrollIntoView({ block: 'start' }));
}

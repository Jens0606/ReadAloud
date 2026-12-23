import { settings, updateSettings } from '../settings';
import { downloadSize, engine, isInstalled, listBuiltinVoices, removeVoice, type BuiltinVoice } from '../tts/builtin';
import { confirmDialog } from './dialogs';
import { h, toast } from './dom';

const mb = (b: number) => `${Math.round(b / 1_000_000)} MB`;

/** A list of built-in voices with Download / Use / Delete, used in the setup dialog and in Settings. */
export async function builtinVoiceList(onChosen: (id: string) => void): Promise<HTMLElement> {
  const wrap = h('div', { class: 'voice-list' });
  const voices = await listBuiltinVoices();
  if (voices.length === 0) {
    wrap.append(h('p', { class: 'warn' }, 'The built-in voices could not be loaded. Check your internet connection and try again.'));
    return wrap;
  }
  const refresh = async () => wrap.replaceWith(await builtinVoiceList(onChosen));
  const groups: [string, string, BuiltinVoice[]][] = [
    ['Natural voices', 'Recommended. The most human-sounding. One shared download of about 350 MB, then each extra voice is under 1 MB.', voices.filter((v) => v.family === 'kokoro')],
    ['Light voices', 'Smaller and quicker to start, but they sound more robotic.', voices.filter((v) => v.family === 'piper')],
  ];
  for (const [title, desc, list] of groups) {
    if (list.length === 0) continue;
    wrap.append(h('div', { class: 'voice-group' }, h('strong', {}, title), h('small', {}, desc)));
    for (const v of list) wrap.append(await voiceRow(v, onChosen, refresh));
  }
  return wrap;
}

async function voiceRow(v: BuiltinVoice, onChosen: (id: string) => void, refresh: () => void): Promise<HTMLElement> {
  const installed = await isInstalled(v.id);
  const chosen = settings().builtinVoice === v.id;
  const need = await downloadSize(v);
  const size = installed ? 'Downloaded' : need < 1_000_000 ? 'Quick download (under 1 MB)' : `${mb(need)} download`;
  const status = h('div', { class: 'voice-meta' }, `${v.accent} · ${v.gender} · ${size}`);
  const bar = h('div', { class: 'progress-fill', style: 'width:0%' });
  const progress = h('div', { class: 'progress', hidden: true }, bar);
  const actions = h('div', { class: 'voice-actions' });
  const row = h('div', { class: 'voice-row' + (chosen ? ' chosen' : '') },
    h('div', { class: 'voice-info' }, h('div', { class: 'voice-name' }, v.name,
      chosen ? h('span', { class: 'badge' }, 'In use') : v.recommended ? h('span', { class: 'badge' }, 'Best') : null), status, progress),
    actions,
  );

  const use = () => {
    updateSettings({ builtinVoice: v.id, engine: 'builtin' });
    onChosen(v.id);
    refresh();
  };

  if (installed) {
    if (!chosen) actions.append(h('button', { class: 'btn primary', type: 'button', onclick: use }, 'Use'));
    const del = h('button', { class: 'btn', type: 'button', 'aria-label': `Delete ${v.name}` }, 'Delete');
    del.onclick = async () => {
      const ok = await confirmDialog(`Delete ${v.name}?`, 'The voice files are removed from this tablet. Getting them back means downloading them again (the natural voices share one large model of about 345 MB).', 'Delete', true);
      if (!ok) return;
      await removeVoice(v.id);
      if (chosen) updateSettings({ builtinVoice: null });
      toast(`${v.name} removed from this tablet.`);
      refresh();
    };
    actions.append(del);
  } else {
    const dl = h('button', { class: 'btn primary', type: 'button' }, 'Download');
    dl.onclick = async () => {
      dl.disabled = true;
      progress.hidden = false;
      status.textContent = 'Downloading… keep this screen open.';
      try {
        await engine.load(v.id, (l, t) => {
          const pct = t ? Math.min(100, Math.round((l / t) * 100)) : 0;
          bar.style.width = pct + '%';
          status.textContent = l >= t && t ? 'Preparing voice…' : t > 2_000_000 ? `Downloading… ${mb(l)} of ${mb(t)}` : 'Downloading…';
        });
        toast(`${v.name} is ready.`);
        use();
      } catch (e) {
        dl.disabled = false;
        progress.hidden = true;
        status.textContent = `Download failed: ${(e as Error).message}. Check your connection and try again.`;
      }
    };
    actions.append(dl);
  }
  return row;
}

/** Shown when Play is pressed and no built-in voice is installed yet. Resolves with the chosen voice id. */
export function voiceSetupDialog(): Promise<string | null> {
  return new Promise(async (resolve) => {
    let result: string | null = null;
    const d = h('dialog', { class: 'dialog wide' });
    const close = h('button', { class: 'btn', type: 'button' }, 'Not now');
    const list = await builtinVoiceList((id) => { result = id; d.close(); });
    d.append(
      h('h2', {}, 'Choose a reading voice'),
      h('p', {}, 'ReadAloud has its own voices that work on any tablet, even offline. Download a voice once (Wi-Fi recommended); after that it is stored on this tablet.'),
      list,
      h('div', { class: 'dialog-actions' }, close),
    );
    close.onclick = () => d.close();
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    d.showModal();
  });
}

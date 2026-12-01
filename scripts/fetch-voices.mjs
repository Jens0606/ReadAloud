// Downloads the built-in Piper voices into public/voices/ (run in CI before
// the build) and writes public/voices/index.json describing what is there.
// Voices that fail to download are skipped, so a missing voice never breaks
// the deployment.
import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0';
export const VOICES = [
  { id: 'en_US-lessac-medium', path: 'en/en_US/lessac/medium', name: 'Lessac', accent: 'American', gender: 'female' },
  { id: 'en_GB-alba-medium', path: 'en/en_GB/alba/medium', name: 'Alba', accent: 'British (Scottish)', gender: 'female' },
  { id: 'en_GB-northern_english_male-medium', path: 'en/en_GB/northern_english_male/medium', name: 'Northern English', accent: 'British', gender: 'male' },
  { id: 'en_US-ryan-medium', path: 'en/en_US/ryan/medium', name: 'Ryan', accent: 'American', gender: 'male' },
];

const out = join(process.cwd(), 'public', 'voices');
mkdirSync(out, { recursive: true });

async function download(url, dest) {
  if (existsSync(dest) && statSync(dest).size > 0) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

const available = [];
for (const v of VOICES) {
  try {
    await download(`${HF}/${v.path}/${v.id}.onnx.json`, join(out, `${v.id}.onnx.json`));
    await download(`${HF}/${v.path}/${v.id}.onnx`, join(out, `${v.id}.onnx`));
    try { await download(`${HF}/${v.path}/MODEL_CARD`, join(out, `${v.id}.MODEL_CARD.txt`)); } catch { /* optional */ }
    const cfg = JSON.parse(readFileSync(join(out, `${v.id}.onnx.json`), 'utf8'));
    available.push({ ...v, path: undefined, bytes: statSync(join(out, `${v.id}.onnx`)).size, sampleRate: cfg.audio.sample_rate });
    console.log('voice ok', v.id);
  } catch (e) {
    console.warn('voice skipped', v.id, e.message);
  }
}
writeFileSync(join(out, 'index.json'), JSON.stringify(available, null, 2));
console.log(`${available.length} voice(s) available`);

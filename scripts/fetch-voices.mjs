// Downloads the built-in Piper voices into public/voices/ (run in CI before
// the build) and writes public/voices/index.json describing what is there.
// Voices that fail to download are skipped, so a missing voice never breaks
// the deployment.
import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0';
// Kokoro-82M (Apache-2.0). The "timestamped" export also reports how long each
// sound lasts, which gives exact word highlighting; fall back to the plain one.
// Full-precision model: in browsers it runs about twice as fast as the q8 one.
const KOKORO_GPU_MODELS = [
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/main/onnx/model.onnx',
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx',
];
// Smaller, quicker copy of the same model (8-bit weights) for the Android app's "Faster" voice engine setting.
const KOKORO_Q8_MODELS = [
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/main/onnx/model_quantized.onnx',
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_quantized.onnx',
];
const KOKORO_VOICES_URL = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices';
export const KOKORO_VOICES = [
  { style: 'af_heart', name: 'Heart', accent: 'American', gender: 'female', recommended: true },
  { style: 'af_bella', name: 'Bella', accent: 'American', gender: 'female' },
  { style: 'bf_emma', name: 'Emma', accent: 'British', gender: 'female' },
  { style: 'bm_george', name: 'George', accent: 'British', gender: 'male' },
  { style: 'am_michael', name: 'Michael', accent: 'American', gender: 'male' },
  { style: 'bm_fable', name: 'Fable', accent: 'British', gender: 'male' },
];
export const VOICES = [
  { id: 'en_US-lessac-medium', path: 'en/en_US/lessac/medium', name: 'Lessac', accent: 'American', gender: 'female' },
  { id: 'en_GB-northern_english_male-medium', path: 'en/en_GB/northern_english_male/medium', name: 'Northern English', accent: 'British', gender: 'male' },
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

// ----- Kokoro (natural voices) -----
mkdirSync(join(out, 'kokoro'), { recursive: true });
const gpuPath = join(out, 'kokoro', 'model-fp32.onnx');
for (const url of KOKORO_GPU_MODELS) {
  try {
    await download(url, gpuPath);
    console.log('kokoro gpu model ok', url);
    break;
  } catch (e) {
    console.warn('kokoro gpu model skipped', e.message);
  }
}
const q8Path = join(out, 'kokoro', 'model-q8.onnx');
for (const url of KOKORO_Q8_MODELS) {
  try {
    await download(url, q8Path);
    console.log('kokoro q8 model ok', url);
    break;
  } catch (e) {
    console.warn('kokoro q8 model skipped', e.message);
  }
}
if (existsSync(gpuPath)) {
  for (const v of KOKORO_VOICES) {
    const dest = join(out, 'kokoro', `${v.style}.bin`);
    try {
      await download(`${KOKORO_VOICES_URL}/${v.style}.bin`, dest);
      available.push({ id: `kokoro-${v.style}`, family: 'kokoro', ...v, bytes: statSync(dest).size, sampleRate: 24000 });
      console.log('voice ok', v.style);
    } catch (e) {
      console.warn('voice skipped', v.style, e.message);
    }
  }
}

// ----- Piper (light voices) -----
for (const v of VOICES) {
  try {
    await download(`${HF}/${v.path}/${v.id}.onnx.json`, join(out, `${v.id}.onnx.json`));
    await download(`${HF}/${v.path}/${v.id}.onnx`, join(out, `${v.id}.onnx`));
    try { await download(`${HF}/${v.path}/MODEL_CARD`, join(out, `${v.id}.MODEL_CARD.txt`)); } catch { /* optional */ }
    const cfg = JSON.parse(readFileSync(join(out, `${v.id}.onnx.json`), 'utf8'));
    available.push({ ...v, family: 'piper', path: undefined, bytes: statSync(join(out, `${v.id}.onnx`)).size, sampleRate: cfg.audio.sample_rate });
    console.log('voice ok', v.id);
  } catch (e) {
    console.warn('voice skipped', v.id, e.message);
  }
}
writeFileSync(join(out, 'index.json'), JSON.stringify(available, null, 2));
console.log(`${available.length} voice(s) available`);

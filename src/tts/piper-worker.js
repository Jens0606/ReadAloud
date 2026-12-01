/* ReadAloud built-in voice worker.
 * Runs the Piper neural voice (espeak-ng phonemizer + ONNX model) off the
 * main thread. Every file is served by ReadAloud itself and kept in Cache
 * Storage, so after the first download it works offline. Copied to
 * public/tts/ by scripts/copy-assets.mjs. */
/* global createPiperPhonemize, ort */
importScripts('piper_phonemize.js', 'ort.wasm.min.js');

const CACHE = 'readaloud-voices-v1';
const base = self.location.href.replace(/[^/]*$/, '');
let phon = null;
let printed = [];
let session = null;
let config = null;
let voiceId = null;

function post(msg, transfer) {
  self.postMessage(msg, transfer || []);
}

/** Fetches a URL through Cache Storage, reporting download progress. */
async function cachedBlob(url, onProgress) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.blob();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) onProgress(loaded, total);
  }
  const blob = new Blob(chunks, { type: res.headers.get('Content-Type') || 'application/octet-stream' });
  try {
    await cache.put(url, new Response(blob, { headers: { 'Content-Length': String(blob.size) } }));
  } catch (e) {
    // Not enough storage to keep it: still usable now, downloaded again next time.
    console.warn('[voice] could not store', url, e);
  }
  return blob;
}

async function loadEngine(progress) {
  if (phon) return;
  const [data, wasm, ortWasm] = await Promise.all([
    cachedBlob(base + 'piper_phonemize.data', (l, t) => progress('engine-data', l, t)),
    cachedBlob(base + 'piper_phonemize.wasm', (l, t) => progress('engine-phon', l, t)),
    cachedBlob(base + 'ort-wasm-simd-threaded.wasm', (l, t) => progress('engine-ort', l, t)),
  ]);
  const dataUrl = URL.createObjectURL(data);
  const wasmUrl = URL.createObjectURL(wasm);
  phon = await createPiperPhonemize({
    print: (d) => printed.push(d),
    printErr: (e) => console.warn('[phonemize]', e),
    locateFile: (f) => (f.endsWith('.data') ? dataUrl : f.endsWith('.wasm') ? wasmUrl : base + f),
  });
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.wasmPaths = { mjs: base + 'ort-wasm-simd-threaded.mjs', wasm: URL.createObjectURL(ortWasm) };
}

async function loadVoice(id, voicesBase) {
  const progress = (part, loaded, total) => post({ type: 'progress', part, loaded, total });
  await loadEngine(progress);
  if (voiceId === id && session) return;
  session = null;
  const cfgBlob = await cachedBlob(`${voicesBase}${id}.onnx.json`);
  config = JSON.parse(await cfgBlob.text());
  const model = await cachedBlob(`${voicesBase}${id}.onnx`, (l, t) => progress('voice', l, t));
  post({ type: 'progress', part: 'starting', loaded: 1, total: 1 });
  session = await ort.InferenceSession.create(await model.arrayBuffer(), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  voiceId = id;
}

function phonemize(text) {
  printed = [];
  phon.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const out = printed.pop();
  if (!out) throw new Error('Phonemizer produced no output');
  return JSON.parse(out);
}

async function synth(text) {
  const t0 = performance.now();
  const ph = phonemize(text);
  const ids = ph.phoneme_ids;
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3]),
  };
  if (config.num_speakers > 1 || Object.keys(config.speaker_id_map || {}).length) {
    feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  }
  const result = await session.run(feeds);
  const pcm = new Float32Array(result.output.data);
  // Phoneme groups per spoken word (espeak separates words with spaces).
  const words = [];
  let count = 0;
  for (const p of ph.phonemes || []) {
    if (p === ' ') { if (count) words.push(count); count = 0; }
    else if (!/[.,;:!?…"'()—–-]/.test(p)) count++;
  }
  if (count) words.push(count);
  return { pcm, sampleRate: config.audio.sample_rate, words, ms: performance.now() - t0 };
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      await loadVoice(m.voiceId, m.voicesBase);
      post({ type: 'loaded', id: m.id, voiceId: m.voiceId });
    } else if (m.type === 'synth') {
      if (!session) throw new Error('Voice not loaded');
      const r = await synth(m.text);
      post({ type: 'audio', id: m.id, ...r }, [r.pcm.buffer]);
    }
  } catch (err) {
    post({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};

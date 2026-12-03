// Compresses synthesized speech for storage: Opus in an Ogg file (the format
// voice messages use, ~11 MB per hour), via the browser's WebCodecs encoder.
// Falls back to WAV if the encoder is not available.
import { pcmToWav } from './builtin';

const OPUS_RATE = 48000; // Ogg Opus granule positions are always 48 kHz
const PRE_SKIP = 312; // encoder look-ahead (6.5 ms) in 48 kHz samples
const BITRATE = 24000;

let crcTable: Uint32Array | null = null;
function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
      crcTable[i] = r >>> 0;
    }
  }
  let crc = 0;
  for (let i = 0; i < data.length; i++) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ data[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

function oggPage(packets: Uint8Array[], granule: number, serial: number, seq: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) { lacing.push(255); n -= 255; }
    lacing.push(n);
  }
  const bodyLen = packets.reduce((a, p) => a + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const v = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
  v.setUint8(4, 0);
  v.setUint8(5, flags);
  v.setUint32(6, granule >>> 0, true);
  v.setUint32(10, Math.floor(granule / 2 ** 32), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  v.setUint32(22, 0, true);
  v.setUint8(26, lacing.length);
  page.set(lacing, 27);
  let o = 27 + lacing.length;
  for (const p of packets) { page.set(p, o); o += p.length; }
  v.setUint32(22, crc32(page), true);
  return page;
}

function opusHead(inputRate: number): Uint8Array {
  const b = new Uint8Array(19);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode('OpusHead'), 0);
  v.setUint8(8, 1); // version
  v.setUint8(9, 1); // mono
  v.setUint16(10, PRE_SKIP, true);
  v.setUint32(12, inputRate, true);
  v.setInt16(16, 0, true);
  v.setUint8(18, 0); // channel mapping family
  return b;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode('ReadAloud');
  const b = new Uint8Array(8 + 4 + vendor.length + 4);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode('OpusTags'), 0);
  v.setUint32(8, vendor.length, true);
  b.set(vendor, 12);
  v.setUint32(12 + vendor.length, 0, true);
  return b;
}

let support: Promise<boolean> | null = null;
function opusSupported(sampleRate: number): Promise<boolean> {
  if (!support) {
    support = (async () => {
      try {
        if (typeof AudioEncoder === 'undefined') return false;
        const r = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: BITRATE });
        return !!r.supported;
      } catch {
        return false;
      }
    })();
  }
  return support;
}

export async function encodeOggOpus(pcm: Float32Array, sampleRate: number): Promise<Blob | null> {
  if (!(await opusSupported(sampleRate))) return null;
  const packets: { data: Uint8Array; samples48: number }[] = [];
  let failed: Error | null = null;
  const enc = new AudioEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, samples48: Math.round(((chunk.duration ?? 20000) * OPUS_RATE) / 1e6) });
    },
    error: (e) => { failed = e as Error; },
  });
  enc.configure({ codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: BITRATE });
  const frame = new AudioData({
    format: 'f32-planar',
    sampleRate,
    numberOfFrames: pcm.length,
    numberOfChannels: 1,
    timestamp: 0,
    data: pcm as Float32Array<ArrayBuffer>,
  });
  enc.encode(frame);
  frame.close();
  await enc.flush();
  enc.close();
  if (failed || packets.length === 0) return null;

  const serial = (Math.random() * 0xffffffff) >>> 0;
  const pages: Uint8Array[] = [oggPage([opusHead(sampleRate)], 0, serial, 0, 0x02), oggPage([opusTags()], 0, serial, 1, 0)];
  const total48 = PRE_SKIP + Math.round((pcm.length * OPUS_RATE) / sampleRate);
  let granule = 0; // counts every decoded sample, including the encoder delay
  let seq = 2;
  for (let i = 0; i < packets.length; i += 50) {
    const group = packets.slice(i, i + 50);
    for (const p of group) granule += p.samples48;
    const last = i + 50 >= packets.length;
    pages.push(oggPage(group.map((p) => p.data), last ? Math.min(granule, total48) : granule, serial, seq++, last ? 0x04 : 0));
  }
  return new Blob(pages as BlobPart[], { type: 'audio/ogg; codecs=opus' });
}

/** Compressed audio for storage (Ogg Opus, or WAV if unsupported). */
export async function encodeClip(pcm: Float32Array, sampleRate: number): Promise<Blob> {
  try {
    const ogg = await encodeOggOpus(pcm, sampleRate);
    if (ogg) return ogg;
  } catch (e) {
    console.warn('[audio] Opus encoding failed, storing WAV', e);
  }
  return pcmToWav(pcm, sampleRate);
}

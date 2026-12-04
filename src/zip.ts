// A small ZIP writer and reader for backup files.
//
// Written to keep large libraries out of memory: an archive is a Blob made of
// the entries' own Blobs plus small headers, and reading slices the file
// instead of loading it. Documents are stored as they are (PDFs are already
// compressed); text entries are deflated when the browser can do it.
// Archives larger than 4 GB use the ZIP64 records.

type ZipData = Blob | Uint8Array | string;

export interface ZipInput {
  name: string;
  /** The content, or a function that fetches it when its turn comes (so only one entry is in memory at a time). */
  data: ZipData | (() => Promise<ZipData>);
  /** Deflate this entry (worth it for text, not for PDFs or pictures). */
  compress?: boolean;
  /** Its share of the work, for the progress bar (default: its size when known, else 1). */
  weight?: number;
}

export interface ZipEntry {
  name: string;
  /** Size once unpacked. */
  size: number;
  /** The entry's content, unpacked and checked against its checksum. */
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const MAX32 = 0xffffffff;

let table: Uint32Array | null = null;
function crcTable(): Uint32Array {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

/** CRC-32 of `bytes`, continuing from `crc` (start with 0). */
export function crc32(bytes: Uint8Array, crc = 0): number {
  const t = crcTable();
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const PIECE = 4 * 1024 * 1024;

async function crcOfBlob(blob: Blob): Promise<number> {
  let crc = 0;
  for (let o = 0; o < blob.size; o += PIECE) {
    crc = crc32(new Uint8Array(await blob.slice(o, o + PIECE).arrayBuffer()), crc);
  }
  return crc;
}

function canDeflate(): boolean {
  try {
    return typeof CompressionStream === 'function' && !!new CompressionStream('deflate-raw');
  } catch {
    return false;
  }
}

async function pipe(blob: Blob, through: GenericTransformStream): Promise<Blob> {
  return new Response(blob.stream().pipeThrough(through as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).blob();
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

class Writer {
  private view: DataView;
  private at = 0;
  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer);
  }
  u16(v: number) { this.view.setUint16(this.at, v, true); this.at += 2; return this; }
  u32(v: number) { this.view.setUint32(this.at, v >>> 0, true); this.at += 4; return this; }
  u64(v: number) { this.u32(v % 0x100000000); return this.u32(Math.floor(v / 0x100000000)); }
  raw(b: Uint8Array) { this.bytes.set(b, this.at); this.at += b.length; return this; }
}

/**
 * Builds a ZIP file. `onProgress` is called with the part done so far (0–1).
 * `forceZip64` writes the large-archive records even for a small file (used by the tests).
 */
export async function buildZip(
  inputs: ZipInput[],
  onProgress?: (fraction: number) => void,
  options: { forceZip64?: boolean; now?: Date } = {},
): Promise<Blob> {
  const enc = new TextEncoder();
  const { time, date } = dosTime(options.now ?? new Date());
  const deflate = canDeflate();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  const weightOf = (i: ZipInput) =>
    i.weight ?? (typeof i.data === 'function' ? 1 : typeof i.data === 'string' ? i.data.length : i.data instanceof Blob ? i.data.size : i.data.length);
  const total = inputs.reduce((n, i) => n + weightOf(i), 0) || 1;
  let done = 0;
  let offset = 0;
  const seen = new Set<string>();

  for (const input of inputs) {
    if (seen.has(input.name)) throw new Error(`Two entries are called “${input.name}”`);
    seen.add(input.name);
    const data = typeof input.data === 'function' ? await input.data() : input.data;
    const plain = data instanceof Blob ? data : new Blob([data as BlobPart]);
    if (plain.size > MAX32) throw new Error(`“${input.name}” is too large for a backup file`);
    const name = enc.encode(input.name);
    const crc = await crcOfBlob(plain);
    let stored = plain;
    let method = 0;
    if (input.compress && deflate && plain.size > 64) {
      const packed = await pipe(plain, new CompressionStream('deflate-raw'));
      if (packed.size < plain.size) { stored = packed; method = 8; }
    }
    const big = options.forceZip64 || offset > MAX32 - 1;

    const local = new Writer(new Uint8Array(30 + name.length));
    local.u32(SIG_LOCAL).u16(method === 8 ? 20 : 10).u16(0x0800).u16(method).u16(time).u16(date)
      .u32(crc).u32(stored.size).u32(plain.size).u16(name.length).u16(0).raw(name);
    parts.push(local.bytes as BlobPart, stored);

    const extra = big ? 12 : 0;
    const dir = new Writer(new Uint8Array(46 + name.length + extra));
    dir.u32(SIG_CENTRAL).u16(big ? 45 : 20).u16(big ? 45 : method === 8 ? 20 : 10).u16(0x0800).u16(method).u16(time).u16(date)
      .u32(crc).u32(stored.size).u32(plain.size).u16(name.length).u16(extra).u16(0).u16(0).u16(0).u32(0)
      .u32(big ? MAX32 : offset).raw(name);
    if (big) dir.u16(1).u16(8).u64(offset);
    central.push(dir.bytes);

    offset += local.bytes.length + stored.size;
    done += weightOf(input);
    onProgress?.(Math.min(1, done / total));
  }

  const dirSize = central.reduce((n, c) => n + c.length, 0);
  const dirStart = offset;
  parts.push(...(central as BlobPart[]));
  const zip64 = options.forceZip64 || inputs.length > 0xfffe || dirStart > MAX32 - 1 || dirSize > MAX32 - 1;
  if (zip64) {
    const end64 = new Writer(new Uint8Array(56 + 20));
    end64.u32(SIG_END64).u64(44).u16(45).u16(45).u32(0).u32(0).u64(inputs.length).u64(inputs.length).u64(dirSize).u64(dirStart)
      .u32(SIG_LOCATOR64).u32(0).u64(dirStart + dirSize).u32(1);
    parts.push(end64.bytes as BlobPart);
  }
  const end = new Writer(new Uint8Array(22));
  const count = zip64 ? 0xffff : inputs.length;
  end.u32(SIG_END).u16(0).u16(0).u16(count).u16(count).u32(zip64 ? MAX32 : dirSize).u32(zip64 ? MAX32 : dirStart).u16(0);
  parts.push(end.bytes as BlobPart);
  return new Blob(parts, { type: 'application/zip' });
}

async function read(file: Blob, start: number, length: number): Promise<DataView> {
  if (start < 0 || length < 0 || start + length > file.size) throw new ZipError();
  return new DataView(await file.slice(start, start + length).arrayBuffer());
}

/** The file is not a ZIP archive this reader understands (damaged, cut short, or something else entirely). */
export class ZipError extends Error {
  constructor(message = 'This is not a complete ZIP file') {
    super(message);
    this.name = 'ZipError';
  }
}

const u64 = (v: DataView, at: number) => v.getUint32(at, true) + v.getUint32(at + 4, true) * 0x100000000;

/** Lists what is in a ZIP file without unpacking it. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  if (file.size < 22) throw new ZipError();
  // The end record sits at the very end, after an optional comment.
  const tailSize = Math.min(file.size, 22 + 0xffff);
  const tailStart = file.size - tailSize;
  const tail = await read(file, tailStart, tailSize);
  let endAt = -1;
  for (let i = tailSize - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_END && i + 22 + tail.getUint16(i + 20, true) <= tailSize) { endAt = i; break; }
  }
  if (endAt < 0) throw new ZipError();
  let count = tail.getUint16(endAt + 10, true);
  let dirSize = tail.getUint32(endAt + 12, true);
  let dirStart = tail.getUint32(endAt + 16, true);
  if (endAt >= 20 && tail.getUint32(endAt - 20, true) === SIG_LOCATOR64) {
    const end64 = await read(file, u64(tail, endAt - 20 + 8), 56);
    if (end64.getUint32(0, true) !== SIG_END64) throw new ZipError();
    count = u64(end64, 32);
    dirSize = u64(end64, 40);
    dirStart = u64(end64, 48);
  }

  const dir = await read(file, dirStart, dirSize);
  const dec = new TextDecoder();
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > dirSize || dir.getUint32(at, true) !== SIG_CENTRAL) throw new ZipError();
    const flags = dir.getUint16(at + 8, true);
    const method = dir.getUint16(at + 10, true);
    const crc = dir.getUint32(at + 16, true);
    let packed = dir.getUint32(at + 20, true);
    let size = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const extraLength = dir.getUint16(at + 30, true);
    const commentLength = dir.getUint16(at + 32, true);
    let offset = dir.getUint32(at + 42, true);
    const name = dec.decode(new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength));
    // ZIP64: the real numbers are in an extra field, in this fixed order.
    let x = at + 46 + nameLength;
    const extraEnd = x + extraLength;
    while (x + 4 <= extraEnd) {
      const id = dir.getUint16(x, true);
      const len = dir.getUint16(x + 2, true);
      if (id === 1) {
        let p = x + 4;
        if (size === MAX32) { size = u64(dir, p); p += 8; }
        if (packed === MAX32) { packed = u64(dir, p); p += 8; }
        if (offset === MAX32) offset = u64(dir, p);
      }
      x += 4 + len;
    }
    at = extraEnd + commentLength;
    if (name.endsWith('/')) continue; // a folder
    if (flags & 1) throw new ZipError('This ZIP file is protected with a password');

    const raw = async (): Promise<Blob> => {
      const head = await read(file, offset, 30);
      if (head.getUint32(0, true) !== SIG_LOCAL) throw new ZipError();
      const start = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      if (start + packed > file.size) throw new ZipError();
      return file.slice(start, start + packed);
    };
    const blob = async (): Promise<Blob> => {
      const data = await raw();
      if (method === 0) return data;
      if (method !== 8) throw new ZipError('This ZIP file is packed in a way ReadAloud cannot open');
      let out: Blob;
      try {
        out = await pipe(data, new DecompressionStream('deflate-raw'));
      } catch {
        throw new ZipError();
      }
      if (out.size !== size) throw new ZipError();
      return out;
    };
    const bytes = async () => {
      const b = new Uint8Array(await (await blob()).arrayBuffer());
      if (crc32(b) !== crc) throw new ZipError(`“${name}” in this file is damaged`);
      return b;
    };
    entries.push({ name, size, bytes, text: async () => new TextDecoder().decode(await bytes()) });
  }
  return entries;
}

import { describe, expect, it } from 'vitest';
import { buildZip, crc32, readZip, ZipError } from '../src/zip';

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const text = 'The quick brown fox jumps over the lazy dog. '.repeat(200);
const binary = new Uint8Array(70_000).map((_, i) => (i * 7919) % 251);

describe('crc32', () => {
  it('matches the well-known check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const a = new TextEncoder().encode('12345'), b = new TextEncoder().encode('6789');
    expect(crc32(b, crc32(a))).toBe(0xcbf43926);
  });
});

describe('zip files', () => {
  it('gives back exactly what was put in', async () => {
    const zip = await buildZip([
      { name: 'readme.txt', data: 'hello' },
      { name: 'documents/Jahresbericht – Überblick.pdf', data: new Blob([binary]) },
      { name: 'data/text.json', data: text, compress: true },
      { name: 'empty.bin', data: new Uint8Array(0) },
    ]);
    const entries = await readZip(zip);
    expect(entries.map((e) => [e.name, e.size])).toEqual([
      ['readme.txt', 5], ['documents/Jahresbericht – Überblick.pdf', binary.length], ['data/text.json', text.length], ['empty.bin', 0],
    ]);
    expect(await entries[0].text()).toBe('hello');
    expect(await entries[1].bytes()).toEqual(binary);
    expect(await entries[2].text()).toBe(text);
    expect((await entries[3].bytes()).length).toBe(0);
    // Text is packed; the document is stored as it is.
    expect(zip.size).toBeLessThan(binary.length + 2000);
  });

  it('reads archives written with the large-file (ZIP64) records', async () => {
    const zip = await buildZip([{ name: 'a.txt', data: 'alpha' }, { name: 'b/c.bin', data: binary }], undefined, { forceZip64: true });
    const entries = await readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'b/c.bin']);
    expect(await entries[0].text()).toBe('alpha');
    expect(await entries[1].bytes()).toEqual(binary);
  });

  it('opens a zip made by another program', async () => {
    // Made with Python's zipfile (deflated), as if the backup had been re-packed.
    const made = 'UEsDBBQAAAAIALCyhF1R1wBzHQAAAIQDAAALAAAAYS9oZWxsby50eHTLSM3JyVdIK8rPVSioLMnIz1PIGBUZFRkVoaMIAFBLAwQUAAAACACwsoRdbCu4wycBAAAACgAABQAAAGIuYmluY2BkYmZhZWPn4OTi5uHl4xcQFBIWERUTl5CUkpaRlZNXUFRSVlFVU9fQ1NLW0dXTNzA0MjYxNTO3sLSytrG1s3dwdHJ2cXVz9/D08vbx9fMPCAwKDgkNC4+IjIqOiY2LT0hMSk5JTUvPyMzKzsnNyy8oLCouKS0rr6isqq6pratvaGxqbmlta+/o7Oru6e3rnzBx0uQpU6dNnzFz1uw5c+fNX7Bw0eIlS5ctX7Fy1eo1a9et37Bx0+YtW7dt37Fz1+49e/ftP3Dw0OEjR48dP3Hy1OkzZ8+dv3Dx0uUrV69dv3Hz1u07d+/df/Dw0eMnT589f/Hy1es3b9+9//Dx0+cvX799//Hz1+8/f//9Zxj1/6j/R/0/6v9R/4/6f9T/o/4fYf4HAFBLAQIUAxQAAAAIALCyhF1R1wBzHQAAAIQDAAALAAAAAAAAAAAAAACAAQAAAABhL2hlbGxvLnR4dFBLAQIUAxQAAAAIALCyhF1sK7jDJwEAAAAKAAAFAAAAAAAAAAAAAACAAUYAAABiLmJpblBLBQYAAAAAAgACAGwAAACQAQAAAAA=';
    const entries = await readZip(new Blob([Uint8Array.from(atob(made), (c) => c.charCodeAt(0))]));
    expect(entries.map((e) => e.name)).toEqual(['a/hello.txt', 'b.bin']);
    expect(await entries[0].text()).toBe('hello from python '.repeat(50));
    const b = await entries[1].bytes();
    expect(b.length).toBe(2560);
    expect(b[255]).toBe(255);
  });

  it('fetches an entry only when its turn comes', async () => {
    const order: string[] = [];
    const zip = await buildZip([
      { name: 'a', data: async () => { order.push('a'); return 'first'; } },
      { name: 'b', data: async () => { order.push('b'); return new Blob(['second']); }, compress: true },
    ], () => order.push('progress'));
    expect(order).toEqual(['a', 'progress', 'b', 'progress']);
    const entries = await readZip(zip);
    expect(await entries[0].text()).toBe('first');
    expect(await entries[1].text()).toBe('second');
  });

  it('reports progress up to the end', async () => {
    const seen: number[] = [];
    await buildZip([{ name: 'a', data: binary }, { name: 'b', data: binary }], (f) => seen.push(f));
    expect(seen).toEqual([0.5, 1]);
  });

  it('refuses two entries with the same name', async () => {
    await expect(buildZip([{ name: 'a', data: '1' }, { name: 'a', data: '2' }])).rejects.toThrow();
  });

  it('notices a file that is not a zip, is cut short, or was damaged', async () => {
    await expect(readZip(new Blob(['%PDF-1.7 this is a document, not a backup']))).rejects.toBeInstanceOf(ZipError);
    await expect(readZip(new Blob([]))).rejects.toBeInstanceOf(ZipError);
    const zip = await bytesOf(await buildZip([{ name: 'a.bin', data: binary }, { name: 't.json', data: text, compress: true }]));
    await expect(readZip(new Blob([zip.subarray(0, zip.length - 40)]))).rejects.toBeInstanceOf(ZipError);
    const bad = zip.slice();
    bad[1000] ^= 0xff; // inside a.bin
    const entries = await readZip(new Blob([bad]));
    await expect(entries[0].bytes()).rejects.toBeInstanceOf(ZipError);
    expect(await entries[1].text()).toBe(text);
  });
});

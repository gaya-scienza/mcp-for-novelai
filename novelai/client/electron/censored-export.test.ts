import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasKnownStealth, hasKnownStealthPixels, pngChunkTypes } from './asset-image-sanitize';
import { createCensoredExporter, createLibrarySourceReader, encodeCensoredImage, encodeCensoredJpeg, handleCensoredExport } from './censored-export';

/** width × height RGBA: left half red, right half blue; alpha 254 / 255 alternating (where NovelAI hides its data). */
function pixelsOf(width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(x < width / 2 ? [220, 30, 30, 254 + ((x + y) & 1)] : [30, 30, 220, 254 + ((x + y) & 1)], (y * width + x) * 4);
  return pixels;
}

/** Embeds a NovelAI stealth signature into either the alpha channel (`[3]`) or RGB channels (`[0, 1, 2]`). */
function withStealthSignature(rgba: Uint8Array, width: number, height: number, signature: 'stealth_pngcomp' | 'stealth_rgbcomp') {
  const out = new Uint8Array(rgba);
  const channels = signature === 'stealth_pngcomp' ? [3] : [0, 1, 2];
  const header = Buffer.from(signature, 'ascii');
  for (let bit = 0; bit < header.length * 8; bit++) {
    const pixel = Math.floor(bit / channels.length);
    const x = Math.floor(pixel / height), y = pixel % height;
    const channel = channels[bit % channels.length];
    const value = (header[bit >> 3] >> (7 - (bit & 7))) & 1;
    const idx = (y * width + x) * 4 + channel;
    out[idx] = (out[idx] & ~1) | value;
  }
  return out;
}

/** The marker segments of a JPEG up to the image data. */
function markers(bytes: Buffer) {
  const found: string[] = [];
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    found.push(marker.toString(16));
    if (marker === 0xda) break;
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return found;
}

let folder = '';
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'censored-export-')); });
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

describe('encodeCensoredImage & encodeCensoredJpeg', () => {
  it('writes a 24-bit lossless PNG by default with zero metadata, zero stealth and exact pixels', async () => {
    const source = pixelsOf(64, 48);
    const bytes = await encodeCensoredImage(source, 64, 48);
    const meta = await sharp(bytes).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels, meta.hasAlpha]).toEqual(['png', 64, 48, 3, false]);
    expect(pngChunkTypes(bytes).every(type => ['IHDR', 'pHYs', 'IDAT', 'IEND'].includes(type))).toBe(true);
    for (const field of ['exif', 'icc', 'xmp', 'iptc', 'comments'] as const) expect((meta as Record<string, unknown>)[field], field).toBeUndefined();
    expect(hasKnownStealth(bytes)).toBe(false);
    const decoded = await sharp(bytes).raw().toBuffer();
    for (let i = 0, j = 0; i < source.length; i += 4, j += 3) {
      expect([decoded[j], decoded[j + 1], decoded[j + 2]]).toEqual([source[i], source[i + 1], source[i + 2]]);
    }
  });

  it('writes a lossless VP8L WebP with zero metadata and exact pixels, and neutralizes RGB LSB stealth headers', async () => {
    const poisoned = withStealthSignature(withStealthSignature(pixelsOf(64, 48), 64, 48, 'stealth_pngcomp'), 64, 48, 'stealth_rgbcomp');
    expect(hasKnownStealthPixels({ width: 64, height: 48, data: Buffer.from(poisoned) })).toBe(true);
    for (const format of ['png', 'webp'] as const) {
      const bytes = await encodeCensoredImage(poisoned, 64, 48, { format });
      const meta = await sharp(bytes).metadata();
      expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual([format, 64, 48, false]);
      for (const field of ['exif', 'icc', 'xmp', 'iptc', 'comments'] as const) expect((meta as Record<string, unknown>)[field], field).toBeUndefined();
      const rgba = await sharp(bytes).ensureAlpha().raw().toBuffer();
      expect(hasKnownStealthPixels({ width: 64, height: 48, data: rgba })).toBe(false);
      // Pixels outside the 40-pixel stealth header column remain 100% bit-exact.
      const at = (10 * 64 + 20) * 4;
      expect([...rgba.subarray(at, at + 3)]).toEqual([220, 30, 30]);
    }
  });

  it('writes a 4:4:4 Annex-K JPEG of the same size with full-resolution colour and nothing but picture data', async () => {
    const bytes = await encodeCensoredJpeg(pixelsOf(64, 48), 64, 48, 98);
    const meta = await sharp(bytes).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels, meta.chromaSubsampling]).toEqual(['jpeg', 64, 48, 3, '4:4:4']);
    expect(meta.hasAlpha).toBe(false);
    for (const field of ['exif', 'icc', 'xmp', 'iptc', 'comments'] as const) expect((meta as Record<string, unknown>)[field], field).toBeUndefined();
    const allowed = new Set(['e0', 'db', 'c0', 'c2', 'c4', 'dd', 'da']);
    expect(markers(bytes).filter(marker => !allowed.has(marker))).toEqual([]);
    const { data } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    expect(Math.abs(data[0] - 220)).toBeLessThan(6); expect(Math.abs(data[63 * 3 + 2] - 220)).toBeLessThan(6);
  });
});

describe('createCensoredExporter', () => {
  it('saves lossless PNG by default and composites directly on the registered original without browser canvas drift', async () => {
    const sourcePixels = pixelsOf(32, 16);
    const sourceFile = path.join(folder, 'registered-original.png');
    const sourcePng = await sharp(Buffer.from(sourcePixels), { raw: { width: 32, height: 16, channels: 4 } })
      .png().withExif({ IFD0: { ImageDescription: 'SECRET_PROMPT' } }).toBuffer();
    await fs.writeFile(sourceFile, sourcePng);
    const repo = {
      get: (kind: any, id: string, rev?: number) => (kind === 'history' && id === 'h1' && (rev === undefined || rev === 2)) ? ({ kind, id, revision: 2, payload: {} } as any) : null,
      versionAssets: () => [{ id: 'a1', role: 'original', payload: { filePath: sourceFile } }] as any,
      itemAssets: () => [],
    };
    const chosen = path.join(folder, 'clean-post');
    const chooseFile = vi.fn(async (_name: string, _format: string) => chosen);
    const run = createCensoredExporter({ chooseFile, chooseFolder: vi.fn(), readSourceBytes: createLibrarySourceReader(repo) });

    const begun = await run({ action: 'begin', count: 1, name: '../a/b:c.png' });
    expect(begun.status).toBe('ready');
    expect(chooseFile).toHaveBeenCalledWith('b_c.png', 'png');
    const session = (begun as { session: string }).session;
    const mask = new Uint8Array(32 * 16);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) mask[y * 32 + x] = 255;
    const written = await run({
      action: 'write', session, name: 'ignored',
      source: { kind: 'history', id: 'h1', revision: 2, assetId: 'a1' },
      mask, style: 'black', feather: 0,
    });
    expect(written).toMatchObject({ status: 'written', file: 'clean-post.png' });
    expect(await run({ action: 'finish', session })).toEqual({ status: 'done', written: 1, reveal: `${chosen}.png` });

    const outBytes = await fs.readFile(`${chosen}.png`);
    expect(outBytes.toString('latin1')).not.toContain('SECRET_PROMPT');
    expect(pngChunkTypes(outBytes).every(type => ['IHDR', 'pHYs', 'IDAT', 'IEND'].includes(type))).toBe(true);
    const decoded = await sharp(outBytes).raw().toBuffer();
    // Inside mask: black. Outside mask: bit-exact original RGB pixels.
    expect([...decoded.subarray(0, 3)]).toEqual([0, 0, 0]);
    const outIdx = (12 * 32 + 24) * 3;
    expect([...decoded.subarray(outIdx, outIdx + 3)]).toEqual([30, 30, 220]);
  });

  it('saves one image to the chosen file in jpg or webp format, normalizing the extension', async () => {
    const chosen = path.join(folder, 'post.png');
    const chooseFile = vi.fn(async (_name: string) => chosen), chooseFolder = vi.fn();
    const run = createCensoredExporter({ chooseFile, chooseFolder });
    await fs.writeFile(path.join(folder, 'post.jpg'), 'old');
    const begun = await run({ action: 'begin', count: 1, name: '../a/b:c.png', format: 'jpg' });
    expect(begun.status).toBe('ready');
    expect(chooseFile).toHaveBeenCalledWith('b_c.jpg', 'jpg');
    const session = (begun as { session: string }).session;
    const written = await run({ action: 'write', session, name: 'ignored', width: 32, height: 16, pixels: pixelsOf(32, 16), quality: 98 });
    expect(written).toMatchObject({ status: 'written', file: 'post.jpg' });
    expect((await sharp(await fs.readFile(path.join(folder, 'post.jpg'))).metadata()).format).toBe('jpeg');
    await expect(run({ action: 'write', session, name: 'x', width: 32, height: 16, pixels: pixelsOf(32, 16), quality: 98 })).rejects.toThrow();
    expect(await run({ action: 'finish', session })).toEqual({ status: 'done', written: 1, reveal: path.join(folder, 'post.jpg') });
    await expect(run({ action: 'finish', session })).rejects.toThrow();
  });

  it('saves several images into the chosen folder under their format extension and never replaces a file', async () => {
    const run = createCensoredExporter({ chooseFile: vi.fn(), chooseFolder: async () => folder });
    await fs.writeFile(path.join(folder, 'a.webp'), 'mine');
    const begun = await run({ action: 'begin', count: 3, name: 'a', format: 'webp' }) as { session: string };
    const write = (name: string) => run({ action: 'write', session: begun.session, name, width: 8, height: 8, pixels: pixelsOf(8, 8) });
    expect(await write('a.png')).toMatchObject({ file: 'a (2).webp' });
    expect(await write('a.png')).toMatchObject({ file: 'a (3).webp' });
    expect(await write('../b')).toMatchObject({ file: 'b.webp' });
    expect(await run({ action: 'finish', session: begun.session })).toEqual({ status: 'done', written: 3, reveal: path.join(folder, 'a (2).webp') });
    expect(await fs.readFile(path.join(folder, 'a.webp'), 'utf8')).toBe('mine');
    expect((await fs.readdir(folder)).sort()).toEqual(['a (2).webp', 'a (3).webp', 'a.webp', 'b.webp']);
  });

  it('reports a cancelled dialog and refuses malformed requests', async () => {
    const run = createCensoredExporter({ chooseFile: async () => undefined, chooseFolder: async () => folder });
    expect(await run({ action: 'begin', count: 1, name: 'a' })).toEqual({ status: 'cancelled' });
    await expect(run({ action: 'begin', count: 0, name: 'a' })).rejects.toThrow();
    await expect(run({ action: 'begin', count: 101, name: 'a' })).rejects.toThrow();
    await expect(run({ action: 'begin', count: 1, name: 'a', format: 'gif' as any })).rejects.toThrow();
    await expect(run({ action: 'write', session: 'nope', name: 'a', width: 8, height: 8, pixels: pixelsOf(8, 8), quality: 95 })).rejects.toThrow();
    const begun = await run({ action: 'begin', count: 2, name: 'a' }) as { session: string };
    const base = { action: 'write', session: begun.session, name: 'a', width: 8, height: 8, pixels: pixelsOf(8, 8), quality: 95 };
    await expect(run({ ...base, pixels: pixelsOf(8, 7) })).rejects.toThrow();
    await expect(run({ ...base, pixels: [...pixelsOf(8, 8)] })).rejects.toThrow();
    await expect(run({ ...base, quality: 101 })).rejects.toThrow();
    await expect(run({ ...base, width: 8.5 })).rejects.toThrow();
    await expect(run({ ...base, width: 100_000, height: 100_000 })).rejects.toThrow();
    await expect(run({ action: 'other' })).rejects.toThrow();
    expect(await fs.readdir(folder)).toEqual([]);
  });
});

describe('handleCensoredExport', () => {
  const frame = {}, window = { isDestroyed: () => false, webContents: { id: 7, mainFrame: frame } } as any;
  it('answers only the main frame of the main window, and turns a failure into a host error', async () => {
    const run = vi.fn(async () => ({ status: 'cancelled' as const }));
    expect(await handleCensoredExport({ sender: { id: 7 }, senderFrame: frame } as any, window, {}, run)).toEqual({ ok: true, result: { status: 'cancelled' } });
    expect(await handleCensoredExport({ sender: { id: 8 }, senderFrame: frame } as any, window, {}, run)).toMatchObject({ ok: false, error: { code: 'forbidden_workspace' } });
    expect(await handleCensoredExport({ sender: { id: 7 }, senderFrame: {} } as any, window, {}, run)).toMatchObject({ ok: false, error: { code: 'forbidden_workspace' } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await handleCensoredExport({ sender: { id: 7 }, senderFrame: frame } as any, window, {}, async () => { throw new Error('disk'); })).toMatchObject({ ok: false, error: { code: 'export_failed', reason: 'library.censored_export_failed' } });
  });
});

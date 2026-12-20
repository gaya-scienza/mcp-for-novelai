import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { openNoFollow } from './platform-fs';
import type { LibraryRepository } from './library/repository';
import {
  CENSOR_FORMATS,
  CENSOR_FORMAT_EXTENSIONS,
  CENSORED_EXPORT_LIMITS as limits,
  censoredExportStem,
  type CensoredExportResult,
  type CensoredExportSource,
  type CensorFormat,
} from '../src/censor/export-types';
import { CENSOR_RANGES, CENSOR_STYLES, type CensorStyle } from '../src/censor/model';
import { renderCensoredPixels } from './censor-image';

/**
 * Safely reads the registered original image bytes of a library item from disk for main-process censor compositing,
 * without trusting any path from the renderer.
 */
export function createLibrarySourceReader(repo: Pick<LibraryRepository, 'get' | 'versionAssets' | 'itemAssets'>) {
  return async (source: CensoredExportSource): Promise<Buffer> => {
    const current = repo.get(source.kind, source.id);
    const item = repo.get(source.kind, source.id, source.revision);
    if (!current || !item) throw new Error('unavailable');
    let originals = repo.versionAssets(item).filter(asset => asset.role === 'original');
    if (!originals.length && current.revision === source.revision) originals = repo.itemAssets(source.kind, source.id).filter(asset => asset.role === 'original');
    const asset = source.assetId ? originals.find(entry => entry.id === source.assetId) : originals[0];
    const filePath = asset?.payload?.filePath;
    if (!asset || typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.split(/[\\/]/).includes('..')) throw new Error('unavailable');
    const canonical = await fs.realpath(filePath);
    const before = await fs.lstat(canonical);
    if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > limits.fileBytes) throw new Error('unavailable');
    const handle = await openNoFollow(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error('unavailable');
      const bytes = Buffer.alloc(opened.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) throw new Error('unavailable');
        offset += read.bytesRead;
      }
      const expectedSha = asset.payload.sha256;
      if (typeof expectedSha === 'string' && expectedSha && createHash('sha256').update(bytes).digest('hex') !== expectedSha.toLowerCase()) throw new Error('unavailable');
      return bytes;
    } finally {
      await handle.close();
    }
  };
}

const STEALTH_HEADER_BYTES = 15;

/**
 * Removes any known NovelAI RGB LSB stealth signature (`stealth_rgbcomp` / `stealth_rgbinfo`) from 3-channel RGB
 * pixels before lossless PNG or lossless WebP encoding. Alpha-channel stealth (`stealth_png*`) is already destroyed
 * by removing the alpha channel. When no RGB stealth header is present (the normal case), the buffer is returned
 * untouched with zero pixel alteration.
 */
export function neutralizeRgbStealthHeader(rgb: Buffer, width: number, height: number): Buffer {
  const header = Buffer.alloc(STEALTH_HEADER_BYTES);
  const totalBits = STEALTH_HEADER_BYTES * 8;
  for (let bit = 0; bit < totalBits; bit++) {
    const pixel = Math.floor(bit / 3);
    if (pixel >= width * height) break;
    const x = Math.floor(pixel / height), y = pixel % height;
    header[bit >> 3] |= (rgb[(y * width + x) * 3 + (bit % 3)] & 1) << (7 - (bit & 7));
  }
  if (!/^stealth_(?:png|rgb)(?:comp|info)/.test(header.toString('ascii'))) return rgb;
  const cleaned = Buffer.from(rgb);
  for (let bit = 0; bit < totalBits; bit++) {
    const pixel = Math.floor(bit / 3);
    if (pixel >= width * height) break;
    const x = Math.floor(pixel / height), y = pixel % height;
    cleaned[(y * width + x) * 3 + (bit % 3)] &= ~1;
  }
  return cleaned;
}

/**
 * Encodes opaque RGBA (4 channels) or RGB (3 channels) pixels into a completely metadata-free, alpha-free, stealth-free
 * image file:
 * - `png`: 24-bit RGB lossless PNG (`compressionLevel: 9`, only IHDR/IDAT/IEND chunks, zero pixel error).
 * - `webp`: 24-bit RGB lossless VP8L WebP (`lossless: true`, ~50% smaller than PNG, zero pixel error, avoids VP8 4:2:0).
 * - `jpg`: 4:4:4 full-chroma standard Annex-K JPEG (`quantisationTable: 0`, `optimiseCoding: true` lossless Huffman
 *   optimization, avoiding MozJPEG table-3/trellis anime lineart & gradient banding artifacts).
 */
export async function encodeCensoredImage(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  options: { format?: CensorFormat; quality?: number } = {},
): Promise<Buffer> {
  const format = options.format ?? 'png';
  const quality = options.quality ?? limits.defaultQuality;
  const channels = pixels.byteLength === width * height * 3 ? 3 : 4;
  const rawBuffer = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  let rgb = channels === 3
    ? rawBuffer
    : await sharp(rawBuffer, { raw: { width, height, channels: 4 }, limitInputPixels: limits.pixels }).removeAlpha().raw().toBuffer();
  if (format !== 'jpg') rgb = neutralizeRgbStealthHeader(rgb, width, height);
  const encoder = sharp(rgb, { raw: { width, height, channels: 3 }, limitInputPixels: limits.pixels }).timeout({ seconds: 30 });
  if (format === 'png') return encoder.png({ compressionLevel: 9 }).toBuffer();
  if (format === 'webp') return encoder.webp({ lossless: true, effort: 4 }).toBuffer();
  return encoder.jpeg({ quality, chromaSubsampling: '4:4:4', optimiseCoding: true, quantisationTable: 0 }).toBuffer();
}

/** Backwards-compatible helper for callers specifying JPEG directly. */
export async function encodeCensoredJpeg(pixels: Uint8Array, width: number, height: number, quality: number): Promise<Buffer> {
  return encodeCensoredImage(pixels, width, height, { format: 'jpg', quality });
}

type Session = { id: string; mode: 'file' | 'folder'; target: string; format: CensorFormat; count: number; written: string[] };
const invalid = (): never => { throw new Error('invalid'); };

const matchesFormatExtension = (chosen: string, format: CensorFormat): boolean => {
  if (format === 'png') return /\.png$/i.test(chosen);
  if (format === 'webp') return /\.webp$/i.test(chosen);
  return /\.jpe?g$/i.test(chosen);
};

/** `<stem>.<ext>` in the folder, or `<stem> (2).<ext>`… when taken; an existing file is never replaced. */
async function writeNew(folder: string, stem: string, extension: string, bytes: Buffer): Promise<string> {
  for (let attempt = 1; attempt <= 999; attempt++) {
    const file = path.join(folder, attempt === 1 ? `${stem}.${extension}` : `${stem} (${attempt}).${extension}`);
    try { await fs.writeFile(file, bytes, { flag: 'wx' }); return file; }
    catch (error: any) { if (error?.code !== 'EEXIST') throw error; }
  }
  throw new Error('names');
}
/** The file the user chose in the save dialog (which asked before replacing): written beside it first, then renamed. */
async function writeChosen(file: string, bytes: Buffer): Promise<string> {
  const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try { await fs.writeFile(temporary, bytes, { flag: 'wx' }); await fs.rename(temporary, file); }
  catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
  return file;
}

function parseSource(raw: unknown): CensoredExportSource {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const s = raw as Record<string, unknown>;
  if (s.kind !== 'history' && s.kind !== 'reference_preset') return invalid();
  if (typeof s.id !== 'string' || !s.id.trim() || s.id.length > 512) return invalid();
  if (!Number.isSafeInteger(s.revision) || (s.revision as number) < 1) return invalid();
  if (s.assetId !== undefined && (typeof s.assetId !== 'string' || !s.assetId.trim() || s.assetId.length > 512)) return invalid();
  return { kind: s.kind, id: s.id, revision: s.revision as number, ...(s.assetId !== undefined ? { assetId: s.assetId } : {}) };
}

export function createCensoredExporter(options: {
  chooseFile(defaultName: string, format: CensorFormat): Promise<string | undefined>;
  chooseFolder(format: CensorFormat): Promise<string | undefined>;
  readSourceBytes?: (source: CensoredExportSource) => Promise<Buffer>;
}) {
  let session: Session | null = null;
  const current = (id: unknown): Session => session && id === session.id ? session : invalid();
  return async (raw: unknown): Promise<CensoredExportResult> => {
    const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : invalid();
    if (args.action === 'begin') {
      const count = args.count as number;
      if (!Number.isSafeInteger(count) || count < 1 || count > limits.images) return invalid();
      const format: CensorFormat = args.format === undefined ? 'png' : CENSOR_FORMATS.includes(args.format as CensorFormat) ? args.format as CensorFormat : invalid();
      const ext = CENSOR_FORMAT_EXTENSIONS[format];
      session = null;
      if (count === 1) {
        const chosen = await options.chooseFile(`${censoredExportStem(args.name)}.${ext}`, format);
        if (!chosen) return { status: 'cancelled' };
        if (!path.isAbsolute(chosen)) return invalid();
        const stripped = chosen.replace(/\.(?:png|jpe?g|webp)$/i, '');
        const file = matchesFormatExtension(chosen, format) ? chosen : `${stripped || chosen}.${ext}`;
        session = { id: randomUUID(), mode: 'file', target: file, format, count, written: [] };
      } else {
        const chosen = await options.chooseFolder(format);
        if (!chosen) return { status: 'cancelled' };
        if (!path.isAbsolute(chosen) || !(await fs.stat(chosen)).isDirectory()) return invalid();
        session = { id: randomUUID(), mode: 'folder', target: chosen, format, count, written: [] };
      }
      return { status: 'ready', session: session.id };
    }
    if (args.action === 'write') {
      const active = current(args.session);
      if (active.written.length >= active.count) return invalid();
      const quality = args.quality === undefined ? limits.defaultQuality : args.quality as number;
      if (!Number.isSafeInteger(quality) || quality < limits.minQuality || quality > limits.maxQuality) return invalid();
      let bytes: Buffer;
      if (args.source !== undefined) {
        if (!options.readSourceBytes) return invalid();
        const source = parseSource(args.source);
        const style = args.style as CensorStyle;
        if (!CENSOR_STYLES.includes(style)) return invalid();
        const range = style === 'blur' ? CENSOR_RANGES.blur : CENSOR_RANGES.mosaic;
        const sizePx = args.sizePx;
        if (sizePx !== undefined && (!Number.isSafeInteger(sizePx) || (sizePx as number) < range.min || (sizePx as number) > range.max || style === 'black' || style === 'white')) return invalid();
        const feather = args.feather === undefined ? 0 : args.feather as number;
        if (!Number.isSafeInteger(feather) || feather < CENSOR_RANGES.feather.min || feather > CENSOR_RANGES.feather.max) return invalid();
        const mask = args.mask === null || args.mask === undefined ? null : args.mask instanceof Uint8Array ? args.mask : invalid();
        if (mask && (mask.byteLength < 1 || mask.byteLength > limits.pixels)) return invalid();
        const sourceBytes = await options.readSourceBytes(source);
        const rendered = await renderCensoredPixels({
          source: sourceBytes,
          mask,
          maskEncoding: 'raw-alpha',
          style,
          sizePx: sizePx as number | undefined,
          featherPx: feather,
        });
        bytes = await encodeCensoredImage(rendered.pixels, rendered.width, rendered.height, { format: active.format, quality });
      } else {
        const width = args.width as number, height = args.height as number, pixels = args.pixels;
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > limits.pixels) return invalid();
        if (!(pixels instanceof Uint8Array) || pixels.byteLength !== width * height * 4) return invalid();
        bytes = await encodeCensoredImage(pixels, width, height, { format: active.format, quality });
      }
      const ext = CENSOR_FORMAT_EXTENSIONS[active.format];
      const file = active.mode === 'file' ? await writeChosen(active.target, bytes) : await writeNew(active.target, censoredExportStem(args.name), ext, bytes);
      active.written.push(file);
      return { status: 'written', bytes: bytes.length, file: path.basename(file) };
    }
    if (args.action === 'finish') {
      const active = current(args.session);
      session = null;
      return { status: 'done', written: active.written.length, reveal: active.written[0] ?? null };
    }
    return invalid();
  };
}

/** Dedicated desktop IPC (like the image export): only the main window's main frame may call it. */
export async function handleCensoredExport(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, window: BrowserWindow | null, args: unknown, run: (args: unknown) => Promise<CensoredExportResult>) {
  if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame) return { ok: false, error: { code: 'forbidden_workspace', message: 'Image exports are accepted only from the current main window.', reason: 'library.export_window_only' } };
  try { return { ok: true, result: await run(args) }; }
  catch { return { ok: false, error: { code: 'export_failed', message: 'The image was not exported. Check the destination and try again.', reason: 'library.censored_export_failed' } }; }
}

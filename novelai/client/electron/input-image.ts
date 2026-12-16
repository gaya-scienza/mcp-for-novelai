import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { InputImageFact } from '../src/types';
import { hostError } from './host-error';

export const INPUT_LIMITS = { bytes: 20 * 1024 * 1024, pixels: 32_000_000, edge: 384, active: 2, decodeSeconds: 5 } as const;
export const inputExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as const;
export const inputHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function inputMime(bytes: Buffer): InputImageFact['mimeType'] | undefined {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (['GIF87a','GIF89a'].includes(bytes.toString('latin1', 0, 6))) return 'image/gif';
}
export function decodeInputData(data: unknown) {
  if (typeof data !== 'string' || !data.length || data.length > 4 * Math.ceil(INPUT_LIMITS.bytes / 3)) throw hostError('invalid_image', 'Provide a base64 image of at most 20 MiB.');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > INPUT_LIMITS.bytes || bytes.toString('base64') !== data) throw hostError('invalid_image', 'The image is not valid base64 or exceeds 20 MiB.');
  return bytes;
}
// libvips may report one page for APNG. Inspect chunk headers, not arbitrary bytes in compressed data.
function animatedPng(bytes: Buffer) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (offset + length + 12 > bytes.length) throw hostError('invalid_image', 'The PNG is truncated.');
    if (bytes.toString('latin1', offset + 4, offset + 8) === 'acTL') return true;
    offset += length + 12;
  }
  return false;
}
export interface ProbeOptions { maxBytes?: number; maxPixels?: number; allowGif?: boolean }
/** Stored pixel dimensions, never EXIF-transformed. Only the preview is rotated. Decode even for original reads. */
export async function inspectInput(bytes: Buffer, options: ProbeOptions = {}, thumbnail = false) {
  if (!bytes.length || bytes.length > (options.maxBytes ?? INPUT_LIMITS.bytes)) throw hostError('image_too_large', 'The image is empty or exceeds the byte limit.');
  const mimeType = inputMime(bytes);
  if (!mimeType || (mimeType === 'image/gif' && !options.allowGif)) throw hostError('unsupported_image', 'Provide a static PNG, JPEG or WebP image.', 'library.image_unsupported');
  const animated = () => hostError('unsupported_image', 'Animated originals are not supported.', 'library.image_animated');
  if (mimeType === 'image/png' && animatedPng(bytes)) throw animated();
  try {
    const image = sharp(bytes, { limitInputPixels: options.maxPixels ?? INPUT_LIMITS.pixels, failOn: 'warning' }).timeout({ seconds: INPUT_LIMITS.decodeSeconds });
    const meta = await image.metadata();
    if (meta.format !== mimeType.slice(6) || !meta.width || !meta.height) throw hostError('invalid_image', 'The image signature, format and size do not agree.', 'library.image_format_mismatch');
    if ((meta.pages ?? 1) !== 1 || (meta.pageHeight && meta.pageHeight !== meta.height)) throw animated();
    const pipeline = image.rotate().resize({ width: INPUT_LIMITS.edge, height: INPUT_LIMITS.edge, fit: 'inside', withoutEnlargement: true });
    const decoded = await (thumbnail ? pipeline.webp({ quality: 76 }) : pipeline.raw()).toBuffer({ resolveWithObject: true });
    const fact: InputImageFact = { mimeType, width: meta.width, height: meta.height, sha256: inputHash(bytes), byteLength: bytes.length };
    return { fact, orientation: meta.orientation, decoded };
  } catch (error: any) {
    if (error?.code === 'unsupported_image' || error?.code === 'invalid_image') throw error;
    throw hostError('invalid_image', 'Image decoding failed or exceeded its limits.');
  }
}
export async function probeInput(bytes: Buffer, options?: ProbeOptions): Promise<InputImageFact> {
  return (await inspectInput(bytes, options)).fact;
}

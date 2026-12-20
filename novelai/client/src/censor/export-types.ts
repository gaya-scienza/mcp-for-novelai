import type { CensorStyle } from './model';

/**
 * Censored image export (desktop): the window either names the registered library original together with a 1-channel
 * 8-bit antialiased stroke mask (null when uncovered) so the main process composites directly on the sharp-decoded
 * original without browser-canvas colour drift, or hands over opaque RGBA pixels as a fallback. The output file is
 * encoded from plain RGB pixels only (PNG 24-bit lossless, WebP VP8L lossless, or 4:4:4 Annex-K JPEG), carrying zero
 * metadata and zero NovelAI stealth signatures.
 */
export type CensorFormat = 'png' | 'webp' | 'jpg';
export const CENSOR_FORMATS: readonly CensorFormat[] = ['png', 'webp', 'jpg'];
export const CENSOR_FORMAT_EXTENSIONS: Record<CensorFormat, string> = Object.freeze({ png: 'png', webp: 'webp', jpg: 'jpg' });
export const CENSOR_FORMAT_MIMES: Record<CensorFormat, 'image/png' | 'image/webp' | 'image/jpeg'> = Object.freeze({
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
});

export const CENSORED_EXPORT_LIMITS = Object.freeze({
  images: 100,
  pixels: 32_000_000,
  fileBytes: 64 * 1024 * 1024,
  minQuality: 60,
  maxQuality: 100,
  defaultQuality: 98,
  stem: 120,
});

export interface CensoredExportSource {
  kind: 'history' | 'reference_preset';
  id: string;
  revision: number;
  assetId?: string;
}

export type CensoredExportWriteRequest =
  /** Main-process sharp pipeline: reads the registered original directly and composites only where mask > 0. */
  | {
      action: 'write';
      session: string;
      name: string;
      source: CensoredExportSource;
      width?: number;
      height?: number;
      mask: Uint8Array | null;
      style: CensorStyle;
      sizePx?: number;
      feather: number;
      quality?: number;
    }
  /** Raw opaque RGBA pixel fallback: width × height × 4 bytes. */
  | {
      action: 'write';
      session: string;
      name: string;
      width: number;
      height: number;
      pixels: Uint8Array;
      quality?: number;
    };

export type CensoredExportRequest =
  /** Asks where to save: a file for one image, a folder for several. */
  | { action: 'begin'; count: number; name: string; format?: CensorFormat }
  | CensoredExportWriteRequest
  | { action: 'finish'; session: string };

export type CensoredExportResult =
  | { status: 'cancelled' }
  | { status: 'ready'; session: string }
  | { status: 'written'; bytes: number; file: string }
  /** reveal: the saved file (the first of several), for "show in folder". */
  | { status: 'done'; written: number; reveal: string | null };

export function isCensoredExportResult(value: unknown): value is CensoredExportResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  switch (result.status) {
    case 'cancelled': return true;
    case 'ready': return typeof result.session === 'string' && result.session.length > 0;
    case 'written': return Number.isSafeInteger(result.bytes) && (result.bytes as number) > 0 && typeof result.file === 'string';
    case 'done': return Number.isSafeInteger(result.written) && (result.written as number) >= 0 && (result.reveal === null || typeof result.reveal === 'string');
    default: return false;
  }
}

/** A file name stem that is safe on macOS, Windows and Linux; never a path. */
export function censoredExportStem(name: unknown): string {
  const base = (typeof name === 'string' ? name : '').split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.(?:png|jpe?g|webp|gif|avif)$/i, '')
    .replace(/[\u0000-\u001f\u007f<>:"|?*\\/]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, CENSORED_EXPORT_LIMITS.stem).replace(/[.\s]+$/g, '');
  return !stem || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? 'image' : stem;
}

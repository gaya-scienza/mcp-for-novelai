import path from 'node:path';
import { createHash } from 'node:crypto';
import type { LibraryItem, LibraryPayload } from './types';

/**
 * Pure projection rules shared by the repository and its migrations: the search text of a record and the file images
 * a version names (with the asset identity and description each one is linked by). Nothing here reads the database.
 */

/** The lowercase NFC search text of a record: its name and every short string value, never file locations or image data. */
export function searchable(payload: LibraryPayload, name: string): string {
  const values = [name];
  const visit = (value: unknown, key = '', depth = 0) => {
    if (depth > 12 || /^(?:data|base64|raw|filePath|fileUrl|preview|thumbnail|imageBase64|maskBase64)$/i.test(key)) return;
    if (typeof value === 'string') { if (value.length < 100_000 && !value.startsWith('data:image/')) values.push(value); }
    else if (Array.isArray(value)) value.forEach(item => visit(item, key, depth + 1));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([childKey, item]) => visit(item, childKey, depth + 1));
  };
  visit(payload);
  return values.join('\n').normalize('NFC').toLowerCase();
}

/** An asset is identified by the path it names: `path:<sha256 of the path text>`. */
export const assetIdFor = (filePath: string): string => `path:${createHash('sha256').update(filePath).digest('hex')}`;

/** The stored description of one projected image (the assets row). */
export function assetPayloadFor(image: LibraryPayload): LibraryPayload {
  return {
    filePath: image.filePath, ...(typeof image.fileUrl === 'string' ? { fileUrl: image.fileUrl } : {}),
    sha256: typeof image.sha256 === 'string' ? image.sha256 : null,
    ...(Number.isFinite(image.width) ? { width: image.width } : {}), ...(Number.isFinite(image.height) ? { height: image.height } : {}),
    ...(Number.isFinite(image.byteLength) ? { byteLength: image.byteLength } : {}), ...(typeof image.mimeType === 'string' ? { mimeType: image.mimeType } : {}),
    availability: 'unknown',
  };
}

/**
 * The file images one version records, by role: its own file (`original`), a favorite's image, `image:<n>`,
 * `preview:<n>` (preview images, including the preview a migrated study keeps) and a recorded tag cover. Only file
 * identities actually recorded in this version are projected; a cover needs the library folder.
 */
export function imagesForItem(item: Pick<LibraryItem, 'kind' | 'payload'>, libraryDirectory?: string): Array<{ role: string; image: LibraryPayload }> {
  const { kind, payload } = item;
  const images: Array<{ role: string; image: LibraryPayload }> = [];
  if (typeof payload.filePath === 'string') images.push({ role: 'original', image: payload });
  if (kind === 'artist_favorite' && typeof payload.image?.filePath === 'string') images.push({ role: 'favorite-image', image: payload.image });
  for (const [index, image] of (Array.isArray(payload.images) ? payload.images : []).entries()) if (image && typeof image === 'object' && typeof image.filePath === 'string') images.push({ role: `image:${index}`, image });
  for (const [index, image] of (Array.isArray(payload.previewImages) ? payload.previewImages : []).entries()) if (image && typeof image === 'object' && typeof image.filePath === 'string') images.push({ role: `preview:${index}`, image });
  // Covers have an independent revision. Old bodies without a recorded cover do not acquire today's cover merely because it is available.
  if (payload.cover && libraryDirectory && /^[a-f0-9]{64}$/.test(payload.cover.sha256)) images.push({ role: 'cover', image: { ...payload.cover, filePath: path.join(libraryDirectory, 'covers', `${payload.cover.sha256}.webp`) } });
  return images;
}

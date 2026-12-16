import fs from 'node:fs/promises';
import { constants, type Stats } from 'node:fs';
import path from 'node:path';
import { openNoFollow } from './platform-fs';
import { INPUT_LIMITS, inputHash, inspectInput } from './input-image';
import { historyInputSlot, inputRoot, pinInput, readInput, type HistoryInputTarget } from './input-media-store';
import type { LibraryRepository } from './library/repository';
import type { LibraryItemAsset } from './library/types';
import { hostError, type HostErrorParams } from './host-error';

export const HISTORY_IMAGE_LIMITS = INPUT_LIMITS;
const fail = (code: string, message: string, reason?: string, params?: HostErrorParams): never => { throw hostError(code, message, reason, params); };
const signature = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
type Variant = 'thumbnail' | 'original';
export type LibraryImageTarget =
  | { kind: 'history'; id: string; revision: number; assetId: string; variant?: Variant }
  | { kind: 'reference_preset'; id: string; revision: number; variant?: Variant };
type Target = LibraryImageTarget;
type ImageKind = Target['kind'];
const KIND_MESSAGES = {
  busy: 'A {kind} image read is already in progress; nothing was queued or retried.',
  symlink: 'The {kind} image path contains a symbolic link or a non-canonical alias.',
  not_file: 'The {kind} image must be a plain file, not a symbolic link or folder.',
  size: 'The {kind} image is empty or exceeds 20 MiB.',
  changed_open: 'The {kind} image changed while it was opened; no image was returned.',
  changed_read: 'The {kind} image changed while it was read; no image was returned.',
  path_changed: 'The {kind} image path changed while it was read.',
  binding_changed: 'The {kind} revision or its registered assets changed while reading; no image was returned.',
  digest: 'The original does not match the digest registered for this {kind} revision.',
  byte_length: 'The original size does not match the {kind} record.',
  missing: 'The registered original is missing or unreadable; the {kind} record is unchanged.',
  decode: 'The {kind} image cannot be decoded safely or exceeds the pixel or decode limits; the original was not changed.',
} as const;
const about = (kind: ImageKind, key: keyof typeof KIND_MESSAGES): [string, string] => [KIND_MESSAGES[key].replaceAll('{kind}', kind), `library.${kind}_image_${key}`];

async function attachment(bytes: Buffer, variant: Variant = 'thumbnail', allowGif = true) {
  const original = variant === 'original';
  const { fact, decoded, orientation } = await inspectInput(bytes, { allowGif }, !original);
  const output = original ? bytes : decoded.data;
  return {
    variant, mimeType: original ? fact.mimeType : 'image/webp',
    width: original ? fact.width : decoded.info.width, height: original ? fact.height : decoded.info.height,
    sourceMimeType: fact.mimeType, sourceWidth: fact.width, sourceHeight: fact.height, sourceByteLength: fact.byteLength,
    byteLength: output.length, sha256: original ? fact.sha256 : inputHash(output), sourceSha256: fact.sha256,
    ...(orientation !== undefined ? { sourceOrientation: orientation } : {}), data: output.toString('base64'),
  };
}

export function createInputImageReader(repo: LibraryRepository) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (target: HistoryInputTarget & { variant?: Variant }, options: { wait?: boolean } = {}) => {
    if (active >= INPUT_LIMITS.active) {
      if (!options.wait) return fail('image_busy', 'The input image reader is busy.');
      await new Promise<void>(resolve => waiting.push(resolve));
    } else active++;
    let release: (() => void) | undefined;
    try {
      const slot = historyInputSlot(repo, target);
      release = pinInput(slot.sha256);
      const index = target.index ?? 0, bytes = readInput(slot, inputRoot(repo));
      const output = await attachment(bytes, target.variant);
      if (output.sourceWidth !== slot.width || output.sourceHeight !== slot.height || historyInputSlot(repo, target).sha256 !== output.sourceSha256) throw hostError('image_changed', 'History input does not match the requested revision.');
      return { kind: 'history', id: target.id, revision: target.revision, slot: target.slot,
        ...(target.slot === 'reference' ? { index } : {}), assetId: `blob:${slot.sha256}`,
        role: target.slot === 'reference' ? `reference:${index}` : target.slot, contentBinding: 'recorded-sha256', ...output };
    } finally {
      release?.();
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

function controlledOriginal(repo: LibraryRepository, file: unknown) {
  if (typeof file !== 'string' || !/\.(?:png|jpe?g|webp)$/i.test(file)) return false;
  const folder = path.dirname(file);
  if (folder === path.join(repo.userDataRoot, 'reference-presets') || folder === path.join(repo.userDataRoot, 'library-media')) return true;
  return path.dirname(folder) === path.join(repo.libraryDirectory, 'studies') && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(path.basename(folder)) && /^original\.(?:png|jpg|webp)$/.test(path.basename(file));
}

/** Only immutable version-registered originals confer read authority. Never accept caller-supplied paths. */
export function createHistoryImageReader(repo: LibraryRepository) {
  let active = 0;
  const resolve = (args: Target): LibraryItemAsset => {
    if (args.kind === 'reference_preset') {
      if (Object.hasOwn(args, 'assetId')) return fail('invalid_argument', 'A reference preset names its single original by id and revision, without assetId.');
      const item = repo.get(args.kind, args.id, args.revision);
      if (!item || !repo.get(args.kind, args.id)) return fail('library_not_found', 'The requested reference preset revision is unavailable.');
      const originals = repo.versionAssets(item).filter(asset => asset.role === 'original');
      if (originals.length !== 1 || !controlledOriginal(repo, originals[0].payload.filePath)) return fail('image_unavailable', 'The reference preset has no single original in a managed folder.');
      return originals[0];
    }
    if (args.kind !== 'history') return fail('invalid_argument', 'Only registered originals of history or reference preset entries are read.', 'library.image_kind');
    if (!repo.get('history', args.id)) return fail('library_not_found', 'The history entry does not exist; no file was read.', 'library.history_image_entry_missing');
    const item = repo.get('history', args.id, args.revision);
    if (!item) return fail('library_not_found', 'The history revision does not exist; name an exact saved revision.', 'library.history_image_revision_missing');
    const originals = repo.versionAssets(item).filter(asset => asset.role === 'original');
    if (!originals.length) return fail('image_unavailable', 'This history revision has no registered original; no image is guessed from other entries or the canvas.', 'library.history_image_unregistered');
    const asset = originals.find(value => value.id === args.assetId);
    if (!asset) return fail('library_conflict', 'assetId is not a registered original of this history revision.', 'library.history_image_asset_mismatch');
    return asset;
  };
  return async (args: Target) => {
    if (active >= HISTORY_IMAGE_LIMITS.active) return fail('image_busy', ...about(args.kind, 'busy'));
    active++;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const asset = resolve(args), binding = JSON.stringify(asset), file = asset.payload.filePath;
      if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return fail('invalid_image', 'The registered image is not a plain local absolute path; URLs and UNC network paths are not read.', 'library.image_path_not_local');
      // Inspect the registered spelling before any filesystem access or
      // lexical folding: symlink/../file can name a DIFFERENT file than resolve().
      const root = path.parse(file).root;
      const components = file.slice(root.length).split(path.sep);
      if (file.includes('\0') || components.some(part => !part || part === '.' || part === '..') || (path.sep === '\\' && (file.includes('/') || !/^[a-zA-Z]:\\$/.test(root)))) return fail('invalid_image', 'The registered image path has non-canonical components; authorized paths are not collapsed or rewritten.', 'library.image_path_noncanonical');
      const absolute = file;
      // Reject filesystem aliases in any component, not only a leaf symlink.
      // The original authority remains unchanged for all checks and reads.
      if (await fs.realpath(absolute) !== absolute) return fail('invalid_image', ...about(args.kind, 'symlink'));
      const before = await fs.lstat(absolute);
      if (!before.isFile() || before.isSymbolicLink()) return fail('invalid_image', ...about(args.kind, 'not_file'));
      if (!before.size || before.size > HISTORY_IMAGE_LIMITS.bytes) return fail('image_too_large', ...about(args.kind, 'size'));
      handle = await openNoFollow(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await handle.stat();
      if (!opened.isFile() || signature(opened) !== signature(before)) return fail('image_changed', ...about(args.kind, 'changed_open'));
      // One extra byte detects growth without unbounded readFile allocation.
      const buffer = Buffer.alloc(opened.size + 1); let used = 0;
      while (used < buffer.length) {
        const next = await handle.read(buffer, used, buffer.length - used, used);
        if (!next.bytesRead) break;
        used += next.bytesRead;
      }
      if (used !== opened.size) return fail('image_changed', ...about(args.kind, 'changed_read'));
      const bytes = buffer.subarray(0, used);
      const unchanged = async () => {
        if (await fs.realpath(absolute) !== absolute) return fail('image_changed', ...about(args.kind, 'path_changed'));
        const [now, current] = await Promise.all([handle!.stat(), fs.lstat(absolute)]);
        if (!current.isFile() || current.isSymbolicLink() || signature(now) !== signature(opened) || signature(current) !== signature(opened)) return fail('image_changed', ...about(args.kind, 'changed_read'));
        if (JSON.stringify(resolve(args)) !== binding) return fail('library_conflict', ...about(args.kind, 'binding_changed'));
      };
      await unchanged();
      const expected = asset.payload.sha256;
      if (expected != null && expected !== inputHash(bytes)) return fail('image_changed', ...about(args.kind, 'digest'));
      if (Number.isSafeInteger(asset.payload.byteLength) && asset.payload.byteLength !== bytes.length) return fail('image_changed', ...about(args.kind, 'byte_length'));
      const output = await attachment(bytes, args.variant, args.kind === 'history');
      if (asset.payload.mimeType && asset.payload.mimeType !== output.sourceMimeType) return fail('invalid_image', 'The registered MIME type does not match the file signature.', 'library.image_mime_mismatch');
      await unchanged();
      if (args.kind === 'history') delete output.sourceOrientation;
      return { kind: args.kind, id: args.id, revision: args.revision, assetId: asset.id, role: 'original', contentBinding: expected ? 'recorded-sha256' : 'read-time-sha256', ...output };
    } catch (error: any) {
      // invalid_argument (unknown kind, or an id the repository refuses) passes through for non-history reads only, so
      // every history failure keeps exactly its earlier code.
      if (['library_not_found','library_conflict','image_unavailable','image_changed','invalid_image','image_too_large','unsupported_image'].includes(error?.code) || (error?.code === 'invalid_argument' && args.kind !== 'history')) throw error;
      if (['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error?.code)) return fail('image_unavailable', ...about(args.kind, 'missing'));
      if (error?.code === 'ELOOP') return fail('invalid_image', 'The registered original contains a symbolic link; reading was refused.', 'library.image_symlink_refused');
      return fail('invalid_image', ...about(args.kind, 'decode'));
    } finally { try { await handle?.close(); } finally { active--; } }
  };
}

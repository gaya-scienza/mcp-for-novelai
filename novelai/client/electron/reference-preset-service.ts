import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AssetLibraryDesktopRequest } from '../src/generated/library-contracts.mjs' with { 'resolution-mode': 'import' };
import type { LibraryRepository } from './library/repository';
import type { LibraryItem } from './library/types';
import type { createHistoryImageReader } from './asset-library-image';
import { beginLibraryFileOperation } from './library-file-operations';
import { validateLibraryPayload } from './library/validation';
import { decodeInputData, inputExtensions, probeInput } from './input-image';
import { claimInput, historyInputSlot, inputRoot, readInput } from './input-media-store';
import { hostError } from './host-error';

type CreateReference = Extract<AssetLibraryDesktopRequest, { action: 'create'; kind: 'reference_preset' }>;
export function referenceFields(current: Record<string, any>, patch: Record<string, any>) {
  const { referenceKind, ...fields } = patch;
  const kind = referenceKind ?? current.kind;
  if (kind === 'vibe' && (fields.strength ?? current.strength) > 1) throw hostError('invalid_argument', 'A Vibe reference takes strength from 0 to 1. Only precise references go up to 5.', 'library.update_vibe_strength', { max: 5 });
  return { ...current, ...fields, kind };
}
export function referenceSummary({ id, revision, name, kind, archived, createdAt, updatedAt, payload }: LibraryItem) {
  const { group, kind: referenceKind, preciseType, strength, fidelity, infoExtracted, width, height, mimeType, sha256, byteLength, notes = '' } = payload;
  return { id, revision, name, group, kind, referenceKind, preciseType, strength, fidelity, infoExtracted, width, height, mimeType, sha256, byteLength, notes, archived, createdAt, updatedAt };
}
export function referenceCreator(repo: LibraryRepository, reader: ReturnType<typeof createHistoryImageReader>, toFileUrl?: (file: string) => string) {
  async function original(image: CreateReference['image']): Promise<{ bytes: Buffer; originalName?: string }> {
    switch (image.kind) {
      case 'staged': {
        const staged = claimInput(image);
        return { bytes: staged.bytes, originalName: image.originalName ?? staged.originalName };
      }
      case 'inline': return { bytes: decodeInputData(image.data), originalName: image.originalName };
      case 'history': {
        const saved = await reader({ ...image, variant: 'original' });
        return { bytes: Buffer.from(saved.data, 'base64') };
      }
      case 'history_input': {
        const fact = historyInputSlot(repo, image);
        if (fact.sha256 !== image.sha256) throw hostError('image_changed', 'The history input digest does not match.');
        return { bytes: readInput(fact, inputRoot(repo)), originalName: fact.origin.name };
      }
    }
  }
  return async ({ image, patch }: CreateReference) => {
    const fields = referenceFields({ kind: 'precise', group: '', preciseType: 'character', strength: 1, fidelity: 1, infoExtracted: 1, informationExtracted: 1 }, patch);
    const { bytes, originalName } = await original(image), fact = await probeInput(bytes);
    const id = randomUUID(), directory = path.join(repo.userDataRoot, 'reference-presets');
    const filePath = path.join(directory, `${id}.${inputExtensions[fact.mimeType]}`);
    const payload = { id, ...fields, name: patch.name.trim(), group: patch.group?.trim() ?? '', ...fact,
      ...(originalName ? { originalName } : {}), createdAt: new Date().toISOString(), filePath, fileUrl: toFileUrl?.(filePath) ?? '' };
    validateLibraryPayload('reference_preset', payload);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(directory)).isDirectory()) throw hostError('image_unavailable', 'Reference presets need a plain directory.');
    const operation = beginLibraryFileOperation(repo, 'create', { kind: 'reference_preset', id, item: payload, target: filePath, byteLength: fact.byteLength, sha256: fact.sha256 });
    let created = false;
    try {
      const file = await fs.open(filePath, 'wx', 0o600);
      created = true;
      try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
      const item = repo.transaction(() => {
        const result = repo.put('reference_preset', id, payload, { expectedRevision: 0 });
        repo.completeFileOperation(operation);
        return result;
      });
      return { item, revision: repo.getRevision() };
    } catch (error) {
      if (created) await fs.rm(filePath, { force: true });
      repo.completeFileOperation(operation);
      throw error;
    }
  };
}

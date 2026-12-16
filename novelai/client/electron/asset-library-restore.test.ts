import { describe, expect, it } from 'vitest';
import { canRestoreContent, restoredContent } from './asset-library-restore';
import type { LibraryItem } from './library/types';

const item = (revision: number, payload: Record<string, any>): LibraryItem => ({ kind: 'reference_preset', id: 'r', revision, name: payload.name, payload, archived: false, source: { namespace: 'reference' }, createdAt: '', updatedAt: '' } as unknown as LibraryItem);

describe('restoring an older version', () => {
  it('brings back a reference image\'s authored fields, keeps its group and image identity', () => {
    const image = { filePath: '/data/reference-presets/r.png', sha256: 'a'.repeat(64), mimeType: 'image/png', byteLength: 10, width: 8, height: 8 };
    const previous = item(1, { ...image, name: 'Fern', group: 'Old group', kind: 'precise', strength: 3.5, preciseType: 'costume', fidelity: 0.4, infoExtracted: 1, informationExtracted: 0.6, notes: 'Keep the outfit.', sourceUrl: 'https://example.com/fern', sourceAuthor: 'Studio' });
    const current = item(2, { ...image, sha256: 'b'.repeat(64), name: 'Fern v2', group: 'New group', kind: 'vibe', strength: 0.5, preciseType: 'character', fidelity: 1, infoExtracted: 0.3, informationExtracted: 1 });
    expect(canRestoreContent('reference_preset')).toBe(true);
    expect(restoredContent(current, previous)).toEqual({ ...image, sha256: 'b'.repeat(64), name: 'Fern', group: 'New group', kind: 'precise', strength: 3.5, preciseType: 'costume', fidelity: 0.4, infoExtracted: 1, informationExtracted: 0.6, notes: 'Keep the outfit.', sourceUrl: 'https://example.com/fern', sourceAuthor: 'Studio' });
    // Fields absent from the older version are absent again.
    expect(restoredContent(previous, current)).not.toHaveProperty('notes');
    expect(restoredContent(previous, current)).not.toHaveProperty('sourceUrl');
  });
});

// Reference preset reads of the repository (library version 9): the reference facets of list(), findReferences,
// referenceUses (projected from history inputSnapshot) and inputBlobRoots (the mark set of the input-blob GC).
import { afterEach, describe, expect, it } from 'vitest';
import { runCleanupsSync } from '../../src/test-support/temp-dirs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { collectInputBlobs, inputSnapshotPresetUses, openLibraryRepository, REFERENCE_PRECISE_TYPES, type LibraryRepository } from './repository';

const roots: string[] = [], repositories: LibraryRepository[] = [];
afterEach(() => runCleanupsSync([...repositories.splice(0).map(repository => () => { try { repository.close(); } catch { /* closed */ } }), ...roots.splice(0).map(root => () => fs.rmSync(root, { recursive: true, force: true }))]));
const hex = (c: string) => c.repeat(64);
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-references-')); roots.push(root);
  const file = path.join(root, 'library.sqlite'), repo = openLibraryRepository({ filePath: file, libraryDirectory: path.join(root, 'library'), userDataRoot: root }); repositories.push(repo);
  const preset = (id: string, name: string, extra: Record<string, unknown> = {}, options: { archived?: boolean } = {}) => repo.put('reference_preset', id, { id, name, group: '', kind: 'precise', filePath: path.join(root, 'reference-presets', `${id}.png`), createdAt: '2026-11-02T00:00:00Z', infoExtracted: 1, strength: 1, preciseType: 'character', fidelity: 1, informationExtracted: 1, width: 8, height: 8, ...extra }, options);
  const slot = (digest: string, origin: Record<string, unknown> = { kind: 'canvas' }, extra: Record<string, unknown> = {}) => ({ origin, sha256: hex(digest), mimeType: 'image/png', byteLength: 10, width: 8, height: 8, ...extra });
  const fromPreset = (id: string, revision: number) => ({ kind: 'reference_preset', id, revision, name: id, group: '' });
  const history = (id: string, inputSnapshot?: unknown, options: { archived?: boolean; createdAt?: string } = {}) => repo.put('history', id, { id, filePath: path.join(root, 'out', `${id}.png`), date: '2026-11-02', params: { positivePrompt: id }, ...(inputSnapshot ? { inputSnapshot } : {}) }, { archived: options.archived, createdAt: options.createdAt });
  return { root, file, repo, preset, slot, fromPreset, history };
}

describe('reference preset facets and findReferences', () => {
  it('filters by group, reference kind and precise type, finds by exact id or NFC name, and pages within 100', () => {
    const f = setup();
    f.preset('p1', 'Café', { group: 'Veil' });
    f.preset('p2', 'Cafe\u0301', { group: 'AH', preciseType: 'style' });
    f.preset('p3', 'wind', { group: 'Veil', kind: 'vibe', strength: 0.5 });
    f.preset('p4', 'archived one', { group: 'Veil' }, { archived: true });
    f.repo.put('note', 'n1', { name: 'Café', group: 'Veil' });
    expect(REFERENCE_PRECISE_TYPES).toContain('character&style_anyoutfit');
    expect(f.repo.list({ group: 'Veil', referenceKind: 'precise' }).items.map(item => item.id)).toEqual(['p1']);
    expect(f.repo.list({ referenceKind: 'vibe' }).items.map(item => item.id)).toEqual(['p3']);
    // A precise type filter matches precise presets only (a vibe records the default type too).
    expect(f.repo.list({ preciseType: 'character', includeArchived: true }).items.map(item => item.id).sort()).toEqual(['p1', 'p4']);
    expect(() => f.repo.list({ preciseType: 'nope' })).toThrow(/precise reference type/);
    expect(() => f.repo.list({ referenceKind: 'other' as never })).toThrow(/reference kind/);

    // Name order is byte order without case (the decomposed name sorts first).
    expect(f.repo.findReferences().items.map(item => item.id)).toEqual(['p2', 'p1', 'p3']);
    expect(f.repo.findReferences({ selector: 'p4' }).total).toBe(0);
    expect(f.repo.findReferences({ selector: 'p4', includeArchived: true }).items.map(item => item.id)).toEqual(['p4']);
    // An exact id wins over names and ignores the other filters; names compare after NFC.
    expect(f.repo.findReferences({ selector: 'p3', group: 'AH' }).items.map(item => item.id)).toEqual(['p3']);
    expect(f.repo.findReferences({ selector: 'Café' }).items.map(item => item.id).sort()).toEqual(['p1', 'p2']);
    expect(f.repo.findReferences({ selector: 'Cafe\u0301', group: 'AH' }).items.map(item => item.id)).toEqual(['p2']);
    expect(f.repo.findReferences({ selector: 'Café', limit: 1, offset: 1 })).toMatchObject({ total: 2, offset: 1, limit: 1, hasMore: false, items: [{ kind: 'reference_preset' }] });
    expect(f.repo.findReferences({ selector: 'cafe' }).total).toBe(0);
    expect(f.repo.findReferences({ query: 'wind', kind: 'note' }).items.map(item => item.id)).toEqual(['p3']);
    expect(f.repo.findReferences({ limit: 100 }).limit).toBe(100);
    expect(f.repo.findReferences().limit).toBe(50);
    expect(() => f.repo.findReferences({ limit: 101 })).toThrow(/100/);
    expect(() => f.repo.findReferences({ selector: '' })).toThrow(/selector/);
  });
});

describe('referenceUses', () => {
  it('lists the live current history images that took a preset as source, mask or reference, with every role', () => {
    const f = setup();
    f.preset('ref', 'ref'); f.preset('ref', 'ref', {}, {}); // revision 2
    f.history('h1', { version: 1, mode: 'i2i', source: f.slot('a', f.fromPreset('ref', 1)), references: [{ kind: 'precise', type: 'character', strength: 1, ...f.slot('b', f.fromPreset('ref', 1)) }, { kind: 'vibe', strength: 0.5, infoExtracted: 1, ...f.slot('c', f.fromPreset('other', 1)) }, { kind: 'precise', type: 'style', strength: 1, ...f.slot('b', f.fromPreset('ref', 2)) }] }, { createdAt: '2026-11-01T00:00:00Z' });
    f.history('h2', { version: 1, mode: 't2i', references: [{ kind: 'precise', type: 'character', strength: 1, ...f.slot('d', f.fromPreset('ref', 2)) }] }, { createdAt: '2026-11-03T00:00:00Z' });
    f.history('h3', { version: 1, mode: 'inpaint', source: f.slot('e'), mask: f.slot('f', f.fromPreset('ref', 2)) }, { archived: true, createdAt: '2026-11-04T00:00:00Z' });
    f.history('h4', { version: 1, mode: 'i2i', source: f.slot('g', f.fromPreset('ref', 1)) }, { createdAt: '2026-11-05T00:00:00Z' });
    // h4's current revision no longer uses the preset; h5 is in Recently Deleted.
    f.history('h4', { version: 1, mode: 'i2i', source: f.slot('g') });
    const h5 = f.history('h5', { version: 1, mode: 'i2i', source: f.slot('h', f.fromPreset('ref', 1)) });
    f.repo.trashItem('history', 'h5', h5.revision, { trashId: '00000000-0000-4000-8000-000000000005', name: 'h5', deletedMs: 1, expiresMs: 2, state: 'trashed', summary: {}, data: {} }, []);

    const uses = f.repo.referenceUses({ id: 'ref' });
    expect(uses).toMatchObject({ total: 2, offset: 0, limit: 50, hasMore: false });
    expect(uses.items.map(item => [item.id, item.roles])).toEqual([
      ['h2', [{ role: 'reference', index: 0, targetRevision: 2 }]],
      ['h1', [{ role: 'source', targetRevision: 1 }, { role: 'reference', index: 0, targetRevision: 1 }, { role: 'reference', index: 2, targetRevision: 2 }]],
    ]);
    expect(f.repo.referenceUses({ id: 'ref', includeArchived: true }).items.map(item => item.id)).toEqual(['h3', 'h2', 'h1']);
    expect(f.repo.referenceUses({ id: 'ref', includeArchived: true }).items[0].roles).toEqual([{ role: 'mask', targetRevision: 2 }]);
    expect(f.repo.referenceUses({ id: 'ref', revision: 1 }).items.map(item => [item.id, item.roles.length])).toEqual([['h1', 2]]);
    expect(f.repo.referenceUses({ id: 'ref', limit: 1 })).toMatchObject({ total: 2, hasMore: true, items: [{ id: 'h2' }] });
    expect(f.repo.referenceUses({ id: 'ref', limit: 1, offset: 1 }).items.map(item => item.id)).toEqual(['h1']);
    expect(f.repo.referenceUses({ id: 'other' }).items.map(item => item.id)).toEqual(['h1']);
    expect(() => f.repo.referenceUses({ id: 'ref', limit: 101 })).toThrow(/100/);
    // Deleting the preset shows the images that use it.
    expect(f.repo.relations({ targetKind: 'reference_preset', targetId: 'ref' }).map(value => value.id)).toContain('h2');
  });

  it('reads only well-formed reference_preset origins', () => {
    expect(inputSnapshotPresetUses({ source: { origin: { kind: 'history', id: 'h', revision: 1 } }, mask: { origin: { kind: 'reference_preset', id: '', revision: 1 } }, references: [null, { origin: { kind: 'reference_preset', id: 'r', revision: 0 } }, { origin: { kind: 'reference_preset', id: 'r', revision: 3 } }] }))
      .toEqual([{ id: 'r', revision: 3, role: 'reference', index: 2 }]);
    expect(inputSnapshotPresetUses('x')).toEqual([]);
  });
});

describe('inputBlobRoots', () => {
  it('collects the top-level original digest of every slot from versions, Recently Deleted and file operations; request facts root nothing', () => {
    const f = setup();
    f.history('h1', { version: 1, mode: 'i2i', source: f.slot('1', { kind: 'file' }, { request: { sha256: hex('9'), mimeType: 'image/png', byteLength: 1, width: 8, height: 8 } }), references: [{ kind: 'vibe', strength: 1, infoExtracted: 1, ...f.slot('2') }] });
    f.history('h1', { version: 1, mode: 'inpaint', source: f.slot('3'), mask: f.slot('4') });
    f.history('h2');
    const h3 = f.history('h3', { version: 1, mode: 'i2i', source: f.slot('5') });
    f.repo.trashItem('history', 'h3', h3.revision, { trashId: '00000000-0000-4000-8000-000000000003', name: 'h3', deletedMs: 1, expiresMs: 2, state: 'trashed', summary: {}, data: {} }, []);
    f.repo.putFileOperation({ id: 'op', action: 'create', state: 'pending', createdAt: '2026-11-02T00:00:00Z', payload: { kind: 'history', id: 'h9', item: { inputSnapshot: { version: 1, mode: 'i2i', source: f.slot('6') } } } });
    expect([...f.repo.inputBlobRoots()].sort()).toEqual(['1', '2', '3', '4', '5', '6'].map(hex));
  });

  it('throws on a record it cannot read completely, so no sweep runs on a partial set', () => {
    const f = setup();
    f.history('h1', { version: 1, mode: 'i2i', source: f.slot('1') });
    f.repo.close(); repositories.splice(0);
    const db = new DatabaseSync(f.file);
    db.prepare("UPDATE versions SET record_json=replace(record_json,?,'short') WHERE kind='history'").run(hex('1'));
    db.close();
    const repo = openLibraryRepository({ filePath: f.file }); repositories.push(repo);
    expect(() => repo.inputBlobRoots()).toThrow(expect.objectContaining({ code: 'library_corrupt', message: expect.stringMatching(/history h1 revision 1/) }));
    for (const bad of [{ inputSnapshot: 'x' }, { inputSnapshot: { references: {} } }, { inputSnapshot: { mask: [] } }, { a: { inputSnapshot: { source: {} } } }])
      expect(() => collectInputBlobs(bad, new Set())).toThrow(/input snapshot/);
    const found = new Set<string>(); collectInputBlobs({ inputSnapshot: null, nested: [{ inputSnapshot: { source: { sha256: hex('a'), request: { anything: true } } } }] }, found);
    expect([...found]).toEqual([hex('a')]);
  });
});

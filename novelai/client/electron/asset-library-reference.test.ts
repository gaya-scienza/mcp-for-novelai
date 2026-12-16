import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { runCleanups } from '../src/test-support/temp-dirs';
import { openLibraryRepository } from './library/repository';
import { createAssetLibraryService } from './asset-library-service';
import { createHistoryImageReader } from './asset-library-image';
import { stageRecipeInput, inputRoot, writeInput } from './input-media-store';
import { probeInput } from './input-image';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => { vi.restoreAllMocks(); await runCleanups(cleanups.splice(0).reverse()); });

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nai-preset-image-')));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const runtimeDir = path.join(root, '.runtime'), libraryDirectory = path.resolve(runtimeDir, '..', 'library'), userData = path.join(root, 'user-data');
  for (const dir of [runtimeDir, libraryDirectory, userData]) await fs.mkdir(dir, { recursive: true });
  const repository = openLibraryRepository({ filePath: path.join(userData, 'library.sqlite'), libraryDirectory, userDataRoot: userData });
  cleanups.push(() => repository.close());
  const service = createAssetLibraryService({ repository });
  const reader = createHistoryImageReader(repository);
  const add = async (bytes: Buffer, name: string) => {
    const { ticket, sha256, byteLength } = await stageRecipeInput({ data: bytes.toString('base64'), originalName: name });
    const result = await service.asset_library({ action: 'create', kind: 'reference_preset', image: { kind: 'staged', ticket, sha256, byteLength }, patch: { name } });
    const { id, revision, payload } = result.item;
    expect(result.revision).toBe(repository.getRevision());
    expect(payload.originalName).toBe(name);
    expect(payload.sha256).toBe(sha256);
    return { id, revision, original: payload.filePath, assetId: repository.versionAssets(result.item)[0].id };
  };
  return { root, repository, service, reader, add };
}
const png = (width: number, height: number, background = '#4a7bd0') => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

it('reads the exact preset revision: thumbnail and original, recorded sha256, the single registered original as assetId', async () => {
  const f = await fixture(), bytes = await png(640, 960), preset = await f.add(bytes, 'portrait.png');
  const facts = { kind: 'reference_preset', id: preset.id, revision: 1, assetId: preset.assetId, role: 'original', sourceMimeType: 'image/png', sourceWidth: 640, sourceHeight: 960, sourceByteLength: bytes.length, sourceSha256: sha256(bytes), contentBinding: 'recorded-sha256' };
  const thumbnail = await f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 1 });
  expect(thumbnail).toMatchObject({ ...facts, variant: 'thumbnail', mimeType: 'image/webp', width: 256, height: 384 });
  expect(thumbnail).not.toHaveProperty('sourceOrientation'); // a PNG without EXIF has no orientation
  const original = await f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 1, variant: 'original' });
  expect(original).toMatchObject({ ...facts, variant: 'original', mimeType: 'image/png', width: 640, height: 960 });
  expect(Buffer.from(original.data, 'base64')).toEqual(bytes);
});

it('every existing revision reads the same original; archived presets stay readable; unknown presets or revisions are library_not_found', async () => {
  const f = await fixture(), bytes = await png(128, 128), preset = await f.add(bytes, 'tile.png');
  await f.service.asset_library({ action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: preset.id, expectedRevision: 1 }], patch: { name: 'renamed' } });
  await f.service.asset_library({ action: 'mutate', command: 'archive', items: [{ kind: 'reference_preset', id: preset.id, expectedRevision: 2 }], patch: { archived: true } });
  expect(f.repository.get('reference_preset', preset.id)?.revision).toBe(3);
  for (const revision of [1, 2, 3]) {
    const original = await f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision, variant: 'original' });
    expect([original.revision, original.assetId, original.sourceSha256]).toEqual([revision, preset.assetId, sha256(bytes)]);
  }
  await expect(f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 4 })).rejects.toMatchObject({ code: 'library_not_found' });
  await expect(f.service.asset_library({ action: 'image', kind: 'reference_preset', id: randomUUID(), revision: 1 })).rejects.toMatchObject({ code: 'library_not_found' });
  // A history id of the same value is a different record: kinds never borrow each other's originals.
  await expect(f.reader({ kind: 'history', id: preset.id, revision: 1, assetId: preset.assetId!, variant: 'thumbnail' })).rejects.toMatchObject({ code: 'library_not_found' });
});

it('a replaced or missing original fails closed; the preset record is unchanged', async () => {
  const f = await fixture(), bytes = await png(256, 128), preset = await f.add(bytes, 'wide.png');
  const snapshot = f.repository.exportSnapshot();
  await fs.writeFile(preset.original, await png(256, 128, '#ff0000'));
  await expect(f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 1 })).rejects.toMatchObject({ code: 'image_changed' });
  await fs.rm(preset.original);
  await expect(f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 1, variant: 'original' })).rejects.toMatchObject({ code: 'image_unavailable', message: expect.stringContaining('reference_preset'), reason: 'library.reference_preset_image_missing' });
  await fs.writeFile(preset.original, bytes);
  await expect(f.service.asset_library({ action: 'image', kind: 'reference_preset', id: preset.id, revision: 1 })).resolves.toMatchObject({ variant: 'thumbnail' });
  expect(f.repository.exportSnapshot()).toEqual(snapshot);
});

it('reports EXIF orientation of a preset original; history replies never carry the field', async () => {
  const f = await fixture();
  const rotated = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#335577' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const upright = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#557733' } }).jpeg().withMetadata({ orientation: 1 }).toBuffer();
  const a = await f.add(rotated, 'rotated.jpg'), b = await f.add(upright, 'upright.jpg');
  const read = await f.service.asset_library({ action: 'image', kind: 'reference_preset', id: a.id, revision: 1 });
  expect(read).toMatchObject({ sourceOrientation: 6, sourceMimeType: 'image/jpeg', sourceWidth: 96, sourceHeight: 64 });
  expect(await f.service.asset_library({ action: 'image', kind: 'reference_preset', id: b.id, revision: 1 })).toMatchObject({ sourceOrientation: 1 });
  // The same rotated JPEG registered as a history original: the history reply shape is unchanged.
  const file = path.join(f.root, 'history.jpg'); await fs.writeFile(file, rotated);
  f.repository.put('history', 'history-jpeg', { id: 'history-jpeg', filePath: file, date: '2026-11-01', params: { positivePrompt: 'x' }, sha256: sha256(rotated), mimeType: 'image/jpeg', byteLength: rotated.length });
  const assetId = f.repository.versionAssets(f.repository.get('history', 'history-jpeg', 1)!).find(asset => asset.role === 'original')!.id;
  const history = await f.service.asset_library({ action: 'image', kind: 'history', id: 'history-jpeg', revision: 1, assetId });
  expect(history).not.toHaveProperty('sourceOrientation');
  expect(history.kind).toBe('history');
});

it('the contract keeps the preset branch closed: no assetId, a preset id, revision ≥ 1; a preset needs a registered original', async () => {
  const f = await fixture(), preset = await f.add(await png(64, 64), 'small.png');
  for (const args of [
    { action: 'image', kind: 'reference_preset', id: preset.id, revision: 1, assetId: preset.assetId },
    { action: 'image', kind: 'reference_preset', id: ' ', revision: 1 },
    { action: 'image', kind: 'reference_preset', id: preset.id, revision: 0 },
    { action: 'image', kind: 'reference_preset', id: preset.id },
    { action: 'image', kind: 'reference_preset', id: preset.id, revision: 1, variant: 'preview' },
    { action: 'image', kind: 'note', id: preset.id, revision: 1 },
  ]) await expect(f.service.asset_library(args)).rejects.toMatchObject({ code: 'invalid_argument' });
  const inline = { action: 'create', kind: 'reference_preset', image: { kind: 'inline', data: (await png(32, 32)).toString('base64') }, patch: { name: 'desktop' } };
  await expect(f.service.asset_library(inline)).rejects.toMatchObject({ code: 'invalid_argument' });
  await expect(f.service.asset_library({ ...inline, command: 'set-custom-tags' })).rejects.toMatchObject({ code: 'invalid_argument' });
  const elsewhere = path.join(f.root, 'elsewhere.png'); await fs.writeFile(elsewhere, await png(64, 64, '#00ff00'));
  f.repository.put('reference_preset', preset.id, { ...f.repository.get('reference_preset', preset.id)!.payload, filePath: elsewhere }, { expectedRevision: 1 });
  await expect(f.reader({ kind: 'reference_preset', id: preset.id, revision: 2, variant: 'thumbnail' })).rejects.toMatchObject({ code: 'image_unavailable' });
  await expect(f.reader({ kind: 'reference_preset', id: preset.id, revision: 1, variant: 'thumbnail' })).resolves.toMatchObject({ revision: 1 });
});

it('animated originals are refused: the preset import rejects them, and the reader refuses one registered anyway', async () => {
  const f = await fixture();
  const frames = Buffer.alloc(8 * 16 * 3); for (let pixel = 0; pixel < 128; pixel++) frames[pixel * 3 + (pixel < 64 ? 0 : 2)] = 255;
  const animated = await sharp(frames, { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } }).webp({ delay: [100, 100] }).toBuffer();
  await expect(f.add(animated, 'animated.webp')).rejects.toMatchObject({ code: 'unsupported_image' });
  const preset = await f.add(await png(8, 8), 'still.png'), current = f.repository.get('reference_preset', preset.id)!;
  const filePath = path.join(path.dirname(preset.original), 'animated.webp');
  const payload = { ...current.payload, filePath, mimeType: 'image/webp', sha256: sha256(animated), byteLength: animated.length };
  f.repository.put('reference_preset', preset.id, payload, { expectedRevision: 1 });
  await fs.writeFile(filePath, animated);
  await expect(f.reader({ kind: 'reference_preset', id: preset.id, revision: 2, variant: 'thumbnail' })).rejects.toMatchObject({ code: 'unsupported_image' });
  await expect(f.reader({ kind: 'reference_preset', id: preset.id, revision: 1, variant: 'thumbnail' })).resolves.toMatchObject({ revision: 1 });
});

it('history failure codes are the ones from before issue #2 (review P3-2); an unknown kind is an argument error', async () => {
  const f = await fixture();
  const code = (target: any) => f.reader(target).then(() => 'ok', (error: any) => error.code);
  expect(await code({ kind: 'history', id: 'h1', revision: 0, assetId: 'a', variant: 'original' })).toBe('library_not_found');
  // The repository refuses ids over 500 characters (the contract allows 512): the reader still answers invalid_image, as before.
  expect(await code({ kind: 'history', id: 'x'.repeat(501), revision: 1, assetId: 'a', variant: 'original' })).toBe('invalid_image');
  await expect(f.service.asset_library({ action: 'image', kind: 'history', id: 'x'.repeat(501), revision: 1, assetId: 'a' })).rejects.toMatchObject({ code: 'invalid_image' });
  expect(await code({ kind: 'note', id: 'n1', revision: 1, assetId: 'a', variant: 'original' })).toBe('invalid_argument');
});

it('preset and history reads share the reader’s two-read admission', async () => {
  const f = await fixture(), preset = await f.add(await png(512, 512), 'busy.png');
  const target = { action: 'image', kind: 'reference_preset', id: preset.id, revision: 1 };
  const pending = [f.service.asset_library(target), f.service.asset_library(target)];
  await expect(f.service.asset_library(target)).rejects.toMatchObject({ code: 'image_busy' });
  await Promise.all(pending);
  await expect(f.service.asset_library(target)).resolves.toMatchObject({ kind: 'reference_preset' });
});

it('creates independent originals from a history output or input; deleting the preset cannot break history inputs or uses', async () => {
  const { repository: repo, service: { asset_library: call }, root, add } = await fixture();
  const bytes = await png(800, 400), fact = await probeInput(bytes), preset = await add(bytes, 'Portrait');
  const origin = { kind: 'reference_preset', id: preset.id, revision: 1, name: 'Portrait', group: '' };
  const slot = { ...fact, origin };
  const inputSnapshot = { version: 1, mode: 'i2i', source: slot, references: [{ ...slot, kind: 'precise', type: 'character', strength: 1 }], settings: { mode: 'i2i', strength: 0.6, extraNoiseSeed: 12 } };
  writeInput(fact, bytes, inputRoot(repo));
  const filePath = path.join(root, 'output.png');
  await fs.writeFile(filePath, await png(200, 200));
  const history = repo.put('history', 'generated', { id: 'generated', filePath, inputSnapshot, params: { positivePrompt: 'garden' } });
  const target = { kind: 'history', id: history.id, revision: 1 };
  const image = { ...target, assetId: repo.versionAssets(history)[0].id };
  const fromOutput = await call({ action: 'create', kind: 'reference_preset', image, patch: { name: 'From history' } });
  expect(fromOutput.item.payload).toMatchObject({ width: 200, height: 200, kind: 'precise', preciseType: 'character', strength: 1 });
  expect(fromOutput.item.payload.filePath).not.toBe(filePath);
  repo.remove('reference_preset', preset.id);
  await fs.unlink(preset.original);
  const request = { action: 'input-image', ...target, slot: 'reference' };
  const thumbnail = await call(request);
  expect(thumbnail).toMatchObject({ ...target, assetId: `blob:${fact.sha256}`, role: 'reference:0', index: 0, contentBinding: 'recorded-sha256', width: 384, height: 192, mimeType: 'image/webp', sourceSha256: fact.sha256 });
  const original = await call({ ...request, variant: 'original', slot: 'source' });
  expect(Buffer.from(original.data, 'base64')).toEqual(bytes);
  await expect(call({ ...request, index: 1 })).rejects.toMatchObject({ code: 'image_unavailable' });
  const fromInput = { action: 'create', kind: 'reference_preset', image: { ...target, kind: 'history_input', slot: 'reference', sha256: fact.sha256 }, patch: { name: 'From input' } };
  await expect(call({ ...fromInput, image: { ...fromInput.image, sha256: '0'.repeat(64) } })).rejects.toMatchObject({ code: 'image_changed' });
  const restored = await call(fromInput);
  expect(await fs.readFile(restored.item.payload.filePath)).toEqual(bytes);
  const uses = { action: 'uses', kind: 'reference_preset', id: preset.id };
  expect(await call(uses)).toMatchObject({ total: 1, items: [{ ...target, roles: [{ role: 'source' }, { role: 'reference', index: 0 }], preview: { assetId: image.assetId } }] });
  expect((await call(uses)).items[0]).not.toHaveProperty('payload');
  expect((await call(uses, { window: true })).items[0].payload).toMatchObject({ filePath });
  expect((await call({ ...uses, revision: 2 })).total).toBe(0);
  repo.put('history', history.id, history.payload, { archived: true });
  expect((await call(uses)).total).toBe(0);
  expect((await call({ ...uses, includeArchived: true })).items).toMatchObject([{ revision: 2, archived: true }]);
});

it('keeps full names and notes, exact NFC selection, grouped window filters, paging and validated kind changes', async () => {
  const { service: { asset_library: call }, repository: repo, add } = await fixture();
  const name = 'Cafe\u0301' + '🌱'.repeat(120), notes = '画面细节'.repeat(200);
  const one = await add(await png(32, 32), name), two = await add(await png(64, 64), name);
  const edit = (expectedRevision: number, patch: Record<string, any>) => call({ action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: one.id, expectedRevision }], patch });
  await edit(1, { notes, strength: 4, group: 'Plants', preciseType: 'costume', sourceAuthor: 'A' });
  const search = { action: 'find-references', selector: name.normalize('NFC') };
  const result = await call({ ...search, limit: 1 });
  expect(result).toMatchObject({ total: 2, nextOffset: 1, hasMore: true, offset: 0, limit: 1 });
  expect(await call({ ...search, offset: 1 })).toMatchObject({ nextOffset: null, hasMore: false });
  const filters = { group: 'Plants', preciseType: 'costume', referenceKind: 'precise' };
  expect(await call({ ...search, ...filters })).toMatchObject({ total: 1, items: [{ id: one.id, name, notes, strength: 4, ...filters }] });
  expect((await call({ action: 'ui-list', kinds: ['reference_preset'], ...filters }, { window: true })).items.map((v: any) => v.id)).toEqual([one.id]);
  expect((await call({ action: 'find-references', selector: two.id })).items[0].id).toBe(two.id);
  await expect(edit(2, { referenceKind: 'vibe' })).rejects.toMatchObject({ code: 'invalid_argument' });
  await edit(2, { referenceKind: 'vibe', strength: 0.5 });
  expect(repo.get('reference_preset', one.id)?.payload).toMatchObject({ kind: 'vibe', notes, strength: 0.5 });
  expect(repo.get('reference_preset', one.id)?.payload).not.toHaveProperty('referenceKind');
});

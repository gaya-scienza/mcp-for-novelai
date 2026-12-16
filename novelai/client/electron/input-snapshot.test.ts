import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import sharp from 'sharp';
vi.mock('axios', () => ({ default: { get: vi.fn(() => { throw new Error('No network'); }), post: vi.fn(() => { throw new Error('No network'); }) } }));
vi.mock('./ipc/store', () => ({ getToken: () => { throw new Error('No account'); }, getSettings: () => { throw new Error('No settings'); } }));
vi.mock('electron', async () => {
  const { PNG } = await import('pngjs');
  const wrap = (buffer: Buffer): any => {
    let png: PNG; try { png = PNG.sync.read(buffer); } catch { return { isEmpty: () => true }; }
    return { isEmpty: () => false, getSize: () => ({ width: png.width, height: png.height }), toPNG: () => PNG.sync.write(png), resize: ({ width, height }: { width: number; height: number }) => {
      const target = new PNG({ width, height });
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const from = (Math.floor(y * png.height / height) * png.width + Math.floor(x * png.width / width)) * 4;
        png.data.copy(target.data, (y * width + x) * 4, from, from + 4);
      }
      return wrap(PNG.sync.write(target));
    } };
  };
  return { app: {}, dialog: {}, nativeImage: { createFromBuffer: wrap } };
});
import { DEFAULT_PARAMS, type InputImageFact, type InputOrigin } from '../src/types';
import { useAppStore } from '../src/store';
import { pickCreativeState } from '../src/workspace/state';
import { collectPromptReview } from '../src/workspace/prompt-review';
import type { GenerationSnapshot } from '../src/workspace/generation-types';
import { buildPromptReview, freezeReviewedGeneration } from './prompt-review';
import { captureManualInputSnapshot, captureReviewInputSnapshot, createInputCaptureStore, inputSnapshotShas, parseInputOriginHints, preciseReferenceFields, requestImageFact, syncInputSettings, withRequestFacts, type InputCaptureStore } from './input-snapshot';
import { readInput, writeInput } from './input-media-store';
import { createManualGeneration } from './manual-generation';
import { createBatchService } from './batch-service';
import { canvasPreparation } from './canvas-recipe-capture';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function png(value: number, width = 64, height = 48) { const image = new PNG({ width, height }); image.data.fill(value); for (let index = 3; index < image.data.length; index += 4) image.data[index] = 255; return PNG.sync.write(image); }
const SOURCE = png(80), MASK = png(255), REF_A = png(30, 40, 40), REF_B = png(200, 32, 56), VIBE = png(120, 24, 24);

/** An input store writing into a temporary directory (the real input-media-store writer), with its pins and writes counted. */
function tempStore(originShas: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'input-snapshot-')); roots.push(root);
  const pins = new Map<string, number>(), writes: string[] = [];
  const base = createInputCaptureStore();
  const store: InputCaptureStore = {
    probe: base.probe,
    write: (fact, bytes) => { writes.push(fact.sha256); writeInput(fact, bytes, path.join(root, 'input-blobs')); },
    pin: sha256 => { pins.set(sha256, (pins.get(sha256) ?? 0) + 1); return () => pins.set(sha256, pins.get(sha256)! - 1); },
    originSha256: (origin: InputOrigin) => originShas[`${origin.kind}:${'id' in origin ? origin.id : ''}:${'revision' in origin ? origin.revision : ''}`] ?? null,
  };
  const held = () => [...pins.values()].reduce((sum, count) => sum + count, 0);
  return { store, root: path.join(root, 'input-blobs'), writes, held };
}
const preset = (id: string, revision = 1): InputOrigin => ({ kind: 'reference_preset', id, revision, name: `Veil-${id}`, group: 'Veil' });
const history = (id: string, revision = 2): InputOrigin => ({ kind: 'history', id, revision, assetId: `path:${'a'.repeat(64)}`, name: 'earlier' });
const frozen = (patch: Partial<GenerationSnapshot> = {}): GenerationSnapshot => ({ params: { ...DEFAULT_PARAMS, positivePrompt: 'cup' }, extras: { charCaptions: [], vibeImages: [], preciseReferences: [] }, ...patch } as GenerationSnapshot);

describe('manual input records', () => {
  it('records a t2i click with no image at all', async () => {
    const { store, writes, held } = tempStore();
    const captured = await captureManualInputSnapshot({ mode: 't2i', snapshot: frozen(), store });
    expect(captured.inputSnapshot).toEqual({ version: 1, mode: 't2i', references: [], settings: { mode: 't2i' } });
    expect(writes).toEqual([]); captured.release(); expect(held()).toBe(0);
  });

  it('stores every original once, keeps a verified library origin and records an unverified one as the canvas', async () => {
    const { store, root, writes, held } = tempStore({ [`reference_preset:p1:1`]: sha(REF_A), [`history:h1:2`]: sha(SOURCE), [`reference_preset:p2:1`]: sha(SOURCE) });
    const snapshot = frozen({
      params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-4-5-full', positivePrompt: 'cup' },
      i2i: { strength: .6, noise: 0, extraNoiseSeed: 0 },
      extras: { charCaptions: [], vibeImages: [{ base64: VIBE.toString('base64'), strength: .7, infoExtracted: .9 }],
        preciseReferences: [
          { base64: `data:image/png;base64,${REF_A.toString('base64')}`, type: 'character_mainoutfit', strength: .8, fidelity: .4 },
          { base64: REF_B.toString('base64'), type: 'costume', strength: 1, fidelity: 1 },
          { base64: REF_A.toString('base64'), type: 'character&style', strength: .5, fidelity: 1 },
        ] },
    });
    const origins = parseInputOriginHints({ source: history('h1'), vibeImages: [{ kind: 'file', name: 'vibe.png' }], preciseReferences: [preset('p1'), preset('p-gone'), preset('p2')] });
    const captured = await captureManualInputSnapshot({ mode: 'i2i', snapshot, source: SOURCE, origins, store });
    const record = captured.inputSnapshot;
    expect(record.source).toMatchObject({ sha256: sha(SOURCE), mimeType: 'image/png', byteLength: SOURCE.length, width: 64, height: 48, origin: history('h1') });
    expect(record.settings).toEqual({ mode: 'i2i', strength: .6, extraNoiseSeed: 0 });
    // V4.5: the Outfit reference is not sent (not recorded), the outfit toggle does not exist, fidelity does.
    expect(record.references).toEqual([
      expect.objectContaining({ kind: 'vibe', sha256: sha(VIBE), strength: .7, infoExtracted: .9, origin: { kind: 'file', name: 'vibe.png' } }),
      expect.objectContaining({ kind: 'precise', type: 'character', strength: .8, fidelity: .4, fit: 'pad', sha256: sha(REF_A), origin: preset('p1') }),
      // The library's original of p2 has other bytes: the canvas.
      expect.objectContaining({ kind: 'precise', type: 'character_style', strength: .5, fidelity: 1, fit: 'pad', sha256: sha(REF_A), origin: { kind: 'canvas' } }),
    ]);
    expect(record.references.some(reference => 'sameOutfit' in reference)).toBe(false);
    expect(new Set(writes)).toEqual(new Set([sha(SOURCE), sha(VIBE), sha(REF_A)]));
    expect(writes).toHaveLength(3);
    expect(held()).toBe(3); captured.release(); captured.release(); expect(held()).toBe(0);
    // The originals stay readable from the input store whatever happens to the files they came from.
    expect(readInput(record.references[1], root).equals(REF_A)).toBe(true);
    expect(inputSnapshotShas(record)).toEqual([sha(SOURCE), sha(VIBE), sha(REF_A), sha(REF_A)]);
  });

  it('V5 sends no Vibe image; precise references keep the outfit toggle and the bucket fit', async () => {
    const { store } = tempStore();
    const snapshot = frozen({ params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', positivePrompt: 'cup' }, extras: { charCaptions: [], vibeImages: [{ base64: VIBE.toString('base64'), strength: 1, infoExtracted: 1 }],
      preciseReferences: [{ base64: REF_B.toString('base64'), type: 'costume', strength: 3, fidelity: .2 }, { base64: REF_A.toString('base64'), type: 'character&style_anyoutfit', strength: 2, fidelity: 1 }] } });
    const { inputSnapshot, release } = await captureManualInputSnapshot({ mode: 't2i', snapshot, store });
    release();
    expect(inputSnapshot.references.map(({ kind, ...rest }) => ({ kind, type: (rest as any).type, sameOutfit: (rest as any).sameOutfit, fidelity: (rest as any).fidelity, fit: (rest as any).fit, strength: rest.strength }))).toEqual([
      { kind: 'precise', type: 'outfit', sameOutfit: undefined, fidelity: undefined, fit: 'bucket', strength: 3 },
      { kind: 'precise', type: 'character_style', sameOutfit: false, fidelity: undefined, fit: 'bucket', strength: 2 },
    ]);
    expect(preciseReferenceFields({ type: 'character', strength: 1, fidelity: 1 }, 'nai-diffusion-3')).toBeNull();
    // The values the request sends (nai-payload.ts): strength rounded and within the model's maximum, V4.5 fidelity as its secondary strength.
    expect(preciseReferenceFields({ type: 'character', strength: 1.7, fidelity: .333 }, 'nai-diffusion-4-5-full')).toMatchObject({ strength: 1, fidelity: .33 });
    expect(preciseReferenceFields({ type: 'character', strength: 4.236, fidelity: NaN }, 'nai-diffusion-4-5-full')).toMatchObject({ strength: 1, fidelity: 1 });
    expect(preciseReferenceFields({ type: 'style', strength: 7, fidelity: .2 }, 'nai-diffusion-5-full')).toEqual({ kind: 'precise', type: 'style', strength: 5, fit: 'bucket' });
    expect(preciseReferenceFields({ type: 'style', strength: -1, fidelity: 1.5 }, 'nai-diffusion-4-5-full')).toMatchObject({ strength: 0, fidelity: 1 });
    expect(preciseReferenceFields({ type: 'style', strength: 2.345, fidelity: 1 }, 'nai-diffusion-5-full')!.strength).toBe(2.35);
  });

  it('records the inpaint mask as a PNG of the source size, before the latent grid', async () => {
    const { store } = tempStore();
    const small = await sharp(png(255, 32, 24)).jpeg().toBuffer();
    const snapshot = frozen({ inpaint: { model: 'nai-diffusion-4-5-full-inpainting', strength: .7, noise: 0, maskBase64: small.toString('base64') } as any });
    const { inputSnapshot, release } = await captureManualInputSnapshot({ mode: 'inpaint', snapshot, source: SOURCE, store });
    release();
    expect(inputSnapshot.mask).toMatchObject({ mimeType: 'image/png', width: 64, height: 48, origin: { kind: 'canvas' } });
    expect(inputSnapshot.settings).toEqual({ mode: 'inpaint', model: 'nai-diffusion-4-5-full-inpainting', strength: .7 });
    const same = await captureManualInputSnapshot({ mode: 'inpaint', snapshot: frozen({ inpaint: { model: 'nai-diffusion-4-5-full-inpainting', strength: .7, noise: 0, maskBase64: MASK.toString('base64') } as any }), source: SOURCE, store });
    same.release();
    expect(same.inputSnapshot.mask!.sha256).toBe(sha(MASK));
  });

  it('refuses the click when an input cannot be stored, and lets every pin go', async () => {
    const { store, held } = tempStore();
    const failing: InputCaptureStore = { ...store, write: (fact, bytes) => { if (fact.sha256 === sha(REF_A)) throw new Error('disk full'); store.write(fact, bytes); } };
    const snapshot = frozen({ params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', positivePrompt: 'cup' }, i2i: { strength: .5, noise: 0, extraNoiseSeed: 9 }, extras: { charCaptions: [], vibeImages: [], preciseReferences: [{ base64: REF_A.toString('base64'), type: 'character', strength: 1, fidelity: 1 }] } });
    await expect(captureManualInputSnapshot({ mode: 'i2i', snapshot, source: SOURCE, store: failing })).rejects.toMatchObject({ code: 'input_capture_failed', reason: 'input.capture_write' });
    expect(held()).toBe(0);
    await expect(captureManualInputSnapshot({ mode: 'i2i', snapshot, source: Buffer.from('not an image'), store })).rejects.toMatchObject({ code: 'input_capture_failed', reason: 'input.capture_probe' });
    await expect(captureManualInputSnapshot({ mode: 'upscale', snapshot: frozen({ upscale: { scale: 2 } }), source: null, store })).rejects.toMatchObject({ code: 'input_capture_failed' });
  });

  it('a manual click carries its record into its batch and keeps the blobs pinned until the batch holds them', async () => {
    const { store, held } = tempStore({ [`reference_preset:p1:1`]: sha(SOURCE) });
    let pinnedDuringEnqueue = -1;
    const batch = { enqueueManual: vi.fn(async (raw: any) => { pinnedDuringEnqueue = held(); return { batchId: 'b-1', raw } as any; }), lookupManual: vi.fn(() => null), itemsAhead: vi.fn(() => 0) };
    const sources = { take: vi.fn(() => ({ bytes: SOURCE, mimeType: 'image/png', name: 'source.png' })) };
    const manual = createManualGeneration({ batch, sources, inputs: store });
    await manual.enqueue({ requestKey: 'manual-0123456789', mode: 'i2i', count: 1, intervalSeconds: 0, params: { ...DEFAULT_PARAMS, positivePrompt: 'cup', seed: 4, seedMode: 'fixed' },
      extras: { charCaptions: [], vibeImages: [], preciseReferences: [] }, i2i: { strength: .5, noise: 0, extraNoiseSeed: 0 }, sourceId: '0b5c6a52-35a8-4a52-9d8e-3c6f4f1b2a01', inputOrigins: { source: preset('p1') } });
    expect(batch.enqueueManual.mock.calls[0][0].snapshot.inputSnapshot).toMatchObject({ mode: 'i2i', source: { sha256: sha(SOURCE), origin: preset('p1') }, references: [] });
    expect(pinnedDuringEnqueue).toBe(1); expect(held()).toBe(0);
    // A WebP source is recorded as the file's own bytes, not its decoded PNG.
    const webp = await sharp(SOURCE).webp().toBuffer();
    sources.take.mockReturnValueOnce({ bytes: SOURCE, mimeType: 'image/png', name: 'source.webp', original: webp } as any);
    await manual.enqueue({ requestKey: 'manual-webp-000000', mode: 'upscale', count: 1, intervalSeconds: 0, params: { ...DEFAULT_PARAMS }, extras: { charCaptions: [], vibeImages: [] }, upscale: { scale: 2 }, sourceId: '0b5c6a52-35a8-4a52-9d8e-3c6f4f1b2a01' });
    expect(batch.enqueueManual.mock.calls[1][0].snapshot.inputSnapshot).toMatchObject({ mode: 'upscale', source: { sha256: sha(webp), mimeType: 'image/webp', origin: { kind: 'canvas' } }, settings: { mode: 'upscale', scale: 2 } });
    // A failed record queues nothing.
    await expect(createManualGeneration({ batch, sources, inputs: { ...store, write: () => { throw new Error('disk full'); } } }).enqueue({ requestKey: 'manual-fail-000000', mode: 'upscale', count: 1, intervalSeconds: 0, params: { ...DEFAULT_PARAMS }, extras: { charCaptions: [], vibeImages: [] }, upscale: { scale: 2 }, sourceId: '0b5c6a52-35a8-4a52-9d8e-3c6f4f1b2a01' }))
      .rejects.toMatchObject({ code: 'input_capture_failed' });
    expect(batch.enqueueManual).toHaveBeenCalledTimes(2); expect(held()).toBe(0);
  });
});

describe('queued recipe input records', () => {
  function initial(patch: Record<string, any> = {}) {
    useAppStore.setState(useAppStore.getInitialState(), true);
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', positivePrompt: 'teacup', width: 64, height: 64, seed: 42, seedMode: 'fixed' }, workbenchImage: { filePath: '/fixture/source.png', fileUrl: 'localmedia://source', width: 64, height: 48 },
      inpaintMask: MASK.toString('base64'), inpaintModel: 'nai-diffusion-5-full-inpainting', ...patch } as any);
    return pickCreativeState(useAppStore.getState());
  }
  const readImage = async () => ({ mimeType: 'image/png', data: SOURCE.toString('base64') });

  it('records the review originals with the request images built from them (i2i with a precise reference)', async () => {
    const { store, held } = tempStore();
    const review = await buildPromptReview(await collectPromptReview(initial({ preciseReferences: [{ id: 'r', base64: REF_B.toString('base64'), type: 'character_mainoutfit', strength: 2, fidelity: 1, previewUrl: '' }] }), 'i2i', readImage));
    expect(review.readiness.status).toBe('ready');
    const snapshot = await freezeReviewedGeneration(review);
    const captured = await captureReviewInputSnapshot(review, snapshot, { source: history('h9'), preciseReferences: [preset('p7', 3)] }, store, { trusted: true });
    const record = captured.inputSnapshot, requestSource = review.assets.find(asset => asset.role === 'request-source')!, requestReference = review.assets.find(asset => asset.role === 'request-reference:0')!;
    expect(record.source).toMatchObject({ sha256: sha(SOURCE), width: 64, height: 48, origin: history('h9'), request: { sha256: requestSource.sha256, width: 64, height: 64 } });
    expect(record.references).toEqual([expect.objectContaining({ kind: 'precise', type: 'character', sameOutfit: true, strength: 2, fit: 'bucket', sha256: sha(REF_B), origin: preset('p7', 3), request: expect.objectContaining({ sha256: requestReference.sha256 }) })]);
    expect(held()).toBe(2); captured.release(); expect(held()).toBe(0);
    // The extra noise seed the batch draws is written into the record too.
    snapshot.inputSnapshot = record; snapshot.i2i!.extraNoiseSeed = 77; syncInputSettings(snapshot);
    expect(snapshot.inputSnapshot.settings).toEqual({ mode: 'i2i', strength: snapshot.i2i!.strength, extraNoiseSeed: 77 });
  });

  it('records the inpaint mask and its latent-grid request; unverified canvas claims become the canvas', async () => {
    const { store } = tempStore({ 'history:h1:2': sha(MASK) });
    const review = await buildPromptReview(await collectPromptReview(initial({ inpaintRecipe: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', positivePrompt: 'brooch', seed: 1, seedMode: 'fixed' } }), 'inpaint', readImage));
    const snapshot = await freezeReviewedGeneration(review);
    const { inputSnapshot, release } = await captureReviewInputSnapshot(review, snapshot, { source: history('h1') }, store);
    release();
    expect(inputSnapshot.source!.origin).toEqual({ kind: 'canvas' });
    expect(inputSnapshot.mask).toMatchObject({ sha256: sha(MASK), width: 64, height: 48, request: { sha256: review.assets.find(asset => asset.role === 'request-mask')!.sha256, width: 64, height: 64 } });
    expect(inputSnapshot.references).toEqual([]);
  });

  it('the canvas capture passes on the claims of the images the mode keeps', () => {
    const preparation = canvasPreparation('t2i', { mode: 't2i', authored: {}, assets: [], inputOrigins: { source: history('h1'), preciseReferences: [null, preset('p1')], vibeImages: [preset('p2')] } });
    expect(preparation.inputOrigins).toEqual({ preciseReferences: [null, preset('p1')] });
    expect(canvasPreparation('upscale', { mode: 'upscale', authored: {}, assets: [], inputOrigins: { source: history('h1'), preciseReferences: [preset('p1')] } }).inputOrigins).toEqual({ source: history('h1') });
    expect(canvasPreparation('i2i', { mode: 'i2i', authored: {}, assets: [], inputOrigins: { source: { kind: 'nope' } } })).not.toHaveProperty('inputOrigins');
  });
});

describe('request facts and roots', () => {
  it('fills request facts a manual generation built, never replacing a recorded one', async () => {
    const { store } = tempStore();
    const { inputSnapshot, release } = await captureManualInputSnapshot({ mode: 'i2i', snapshot: frozen({ params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', positivePrompt: 'cup' }, i2i: { strength: .5, noise: 0, extraNoiseSeed: 0 },
      extras: { charCaptions: [], vibeImages: [], preciseReferences: [{ base64: REF_A.toString('base64'), type: 'style', strength: 1, fidelity: 1 }] } }), source: SOURCE, store });
    release();
    const resized = png(80, 64, 64), prepared = png(30, 64, 64);
    const filled = withRequestFacts(inputSnapshot, { source: requestImageFact(resized.toString('base64')), precise: [requestImageFact(prepared)], extraNoiseSeed: 31 })!;
    expect(filled.source!.request).toEqual({ sha256: sha(resized), mimeType: 'image/png', byteLength: resized.length, width: 64, height: 64 } satisfies InputImageFact);
    expect(filled.references[0].request!.sha256).toBe(sha(prepared));
    expect(filled.settings).toEqual({ mode: 'i2i', strength: .5, extraNoiseSeed: 31 });
    expect(withRequestFacts(filled, { source: requestImageFact(SOURCE) })!.source!.request!.sha256).toBe(sha(resized));
    expect(inputSnapshot.source!.request).toBeUndefined();
    expect(requestImageFact(Buffer.from('nope'))).toBeNull();
  });

  it('a present but malformed record makes the root scan fail instead of reading fewer roots', () => {
    expect(inputSnapshotShas(undefined)).toEqual([]);
    expect(() => inputSnapshotShas({ version: 1, mode: 't2i', references: [{ sha256: 'x' }], settings: { mode: 't2i' } } as any)).toThrow(expect.objectContaining({ code: 'input_roots_unreadable' }));
  });

  it('batch roots name the inputs of unfinished batches only', async () => {
    const record = { version: 1, mode: 't2i', references: [{ ...requestImageFact(REF_A)!, origin: { kind: 'canvas' }, kind: 'precise', type: 'style', strength: 1, fit: 'bucket' }], settings: { mode: 't2i' } };
    const generation = { submit: vi.fn(() => new Promise<never>(() => {})), lookup: vi.fn(() => null), read: vi.fn(), cancel: vi.fn(), subscribe: undefined } as any;
    const service = createBatchService({ generation, isBusy: () => true });
    expect(service.inputRoots()).toEqual(new Set());
    await service.enqueueManual({ workspaceId: 'recipe-queue', expectedRevision: 0, requestKey: 'manual-roots-00000', execution: 'queued', mode: 't2i', count: 1, intervalSeconds: 0, seeds: [1],
      snapshot: { params: { ...DEFAULT_PARAMS, positivePrompt: 'cup' }, extras: { charCaptions: [], vibeImages: [], preciseReferences: [] }, inputSnapshot: record } });
    expect(service.inputRoots()).toEqual(new Set([sha(REF_A)]));
    // A malformed record is refused at the enqueue, so it can never stop a collection.
    await expect(service.enqueueManual({ workspaceId: 'recipe-queue', expectedRevision: 0, requestKey: 'manual-roots-00001', execution: 'queued', mode: 't2i', count: 1, intervalSeconds: 0, seeds: [1],
      snapshot: { params: { ...DEFAULT_PARAMS, positivePrompt: 'cup' }, extras: { charCaptions: [], vibeImages: [], preciseReferences: [] }, inputSnapshot: { ...record, references: [{ sha256: 'x' }] } } })).rejects.toMatchObject({ code: 'invalid_arguments' });
    await service.dispose();
  });
});

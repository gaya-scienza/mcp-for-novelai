import Ajv from 'ajv';
import sharp from 'sharp';
import contracts from '../src/generated/library-contracts.json';
import { naiPreciseReferenceCapability, preciseReferenceBaseType, preciseReferenceSameOutfit, supportsNAIVibeTransfer, isPreciseReferenceType,
  type InputImageFact, type InputImageSlot, type InputModeSettings, type InputOrigin, type InputReferenceSlot, type InputSnapshot, type PreciseReferenceItem, type VibeTransferItem } from '../src/types';
import { isSeededGeneration, type GenerationMode, type GenerationSnapshot } from '../src/workspace/generation-types';
import type { PromptReviewInput, PromptReviewAsset } from '../src/workspace/prompt-review';
import type { InputOrigins } from '../src/workspace/input-origins';
import { hostError } from './host-error';
import { inputHash, inputMime, probeInput } from './input-image';
import { pinInput, snapshotFacts, writeInput } from './input-media-store';

/**
 * inputSnapshot (reference convergence #5): what a generated image was made from, captured while the original input
 * bytes and their library identities are still at hand. Every original image (source, mask, each sent reference) is
 * written to the content-addressed input store (input-media-store, by sha256) and named in the snapshot by its fact;
 * the request image actually sent (cropped, resized, latent-grid mask) is recorded as a fact only (`request`).
 *
 * Queue path: queue-recipe-service freezes a reviewed recipe and calls captureReviewInputSnapshot. Manual path:
 * manual-generation calls captureManualInputSnapshot at the click's enqueue. Both pin every blob they wrote until the
 * batch that names it is registered (batch-service inputRoots then keeps it), and refuse the enqueue (nothing is sent
 * or charged) when an input cannot be captured.
 */

/** Library identities a caller claims for its inputs (the window's InputOrigins, aligned with extras; a queued recipe
 * adds its mask): null or missing is no claim. */
export type InputOriginHints = InputOrigins & { mask?: InputOrigin };
export interface InputCaptureStore {
  probe(bytes: Buffer): Promise<InputImageFact>;
  write(fact: InputImageFact, bytes: Buffer): void;
  pin(sha256: string): () => void;
  /** The sha256 of a library record's original image at the origin's revision, or null (missing, other revision). */
  originSha256?(origin: InputOrigin): Promise<string | null> | string | null;
}
export interface CapturedInputSnapshot { inputSnapshot: InputSnapshot; release(): void }

/** Inputs the generation already accepted are recorded as they are: the manual source limit (128 MiB, 64 MP), GIF included. */
export const INPUT_CAPTURE_LIMITS = Object.freeze({ maxBytes: 128 * 1024 * 1024, maxPixels: 64 * 1024 * 1024, allowGif: true });

export function createInputCaptureStore(deps: Partial<InputCaptureStore> = {}): InputCaptureStore {
  return {
    probe: deps.probe ?? (bytes => probeInput(bytes, INPUT_CAPTURE_LIMITS)),
    write: deps.write ?? ((fact, bytes) => writeInput(fact, bytes)),
    pin: deps.pin ?? (sha256 => pinInput(sha256)),
    ...(deps.originSha256 ? { originSha256: deps.originSha256 } : {}),
  };
}

const ajv = new Ajv({ strict: false, strictNumbers: true, allErrors: true, coerceTypes: false, useDefaults: false, removeAdditional: false });
const snapshotSchema = (contracts.schemas.generatedHistoryPayload.properties as Record<string, any>).inputSnapshot;
const validSnapshot = ajv.compile(snapshotSchema);
const validOrigin = ajv.compile(snapshotSchema.properties.source.properties.origin);
const validFact = ajv.compile({ ...snapshotSchema.properties.source.properties.request });

const fail = (message: string, reason: string): never => { throw hostError('input_capture_failed', `${message} Nothing was queued or sent.`, reason); };
const CANVAS: InputOrigin = { kind: 'canvas' };
const sha256 = inputHash;
const base64Bytes = (data: unknown) => typeof data === 'string' && data ? Buffer.from(data.replace(/^data:[^,]*;base64,/, ''), 'base64') : null;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngSize = (bytes: Buffer) => bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.toString('ascii', 12, 16) === 'IHDR' ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : null;

/** The fact of a review asset (bytes known, no decode): null when it would not pass the fact schema. */
export function reviewAssetFact(asset: Pick<PromptReviewAsset, 'data' | 'mimeType' | 'width' | 'height' | 'sha256'> | undefined): InputImageFact | null {
  if (!asset) return null;
  const bytes = base64Bytes(asset.data);
  if (!bytes?.length) return null;
  const fact = { sha256: asset.sha256, mimeType: asset.mimeType, byteLength: bytes.length, width: asset.width, height: asset.height };
  return validFact(fact) ? fact as InputImageFact : null;
}

/** A capture in progress: every original is probed, pinned and written once (by sha256), every pin released together. */
function session(store: InputCaptureStore) {
  const facts = new Map<string, Promise<InputImageFact>>(), releases: Array<() => void> = [];
  let released = false;
  const release = () => { if (released) return; released = true; for (const done of releases.splice(0)) { try { done(); } catch { /* A released pin never blocks the others. */ } } };
  const capture = async (bytes: Buffer, what: string): Promise<InputImageFact> => {
    const key = sha256(bytes);
    let pending = facts.get(key);
    if (!pending) {
      pending = (async () => {
        let fact: InputImageFact;
        try { fact = await store.probe(bytes); } catch { return fail(`The ${what} image could not be read for its input record.`, 'input.capture_probe'); }
        if (fact.sha256 !== key || fact.byteLength !== bytes.length) return fail(`The ${what} image changed while its input record was made.`, 'input.capture_probe');
        releases.push(store.pin(fact.sha256));
        try { store.write(fact, bytes); } catch { return fail(`The ${what} image could not be stored for its input record.`, 'input.capture_write'); }
        return { sha256: fact.sha256, mimeType: fact.mimeType, byteLength: fact.byteLength, width: fact.width, height: fact.height };
      })();
      facts.set(key, pending);
    }
    return { ...(await pending) };
  };
  /** A claimed library origin stands when it is trusted (the host resolved the bytes from it) or the library's original
   * at that revision has these bytes; anything else is recorded as the fallback (canvas). */
  const origin = async (claimed: unknown, fact: InputImageFact, trusted: boolean, fallback: InputOrigin): Promise<InputOrigin> => {
    if (!claimed || !validOrigin(claimed)) return structuredClone(fallback);
    const value = structuredClone(claimed) as InputOrigin;
    if (value.kind === 'file' || value.kind === 'canvas' || trusted) return value;
    try { return (await store.originSha256?.(value)) === fact.sha256 ? value : structuredClone(fallback); }
    catch { return structuredClone(fallback); }
  };
  const slot = async (bytes: Buffer, what: string, claimed: unknown, trusted: boolean, fallback: InputOrigin, request?: InputImageFact | null): Promise<InputImageSlot> => {
    const fact = await capture(bytes, what);
    return { ...fact, origin: await origin(claimed, fact, trusted, fallback), ...(request ? { request } : {}) };
  };
  return { slot, release };
}

/** The mode settings of a frozen snapshot. An extra noise seed not yet drawn is 0 here; syncInputSettings fills it in. */
export function inputModeSettings(mode: GenerationMode, snapshot: GenerationSnapshot): InputModeSettings {
  const noiseSeed = () => Number.isSafeInteger(snapshot.i2i?.extraNoiseSeed) && snapshot.i2i!.extraNoiseSeed > 0 ? snapshot.i2i!.extraNoiseSeed : 0;
  switch (mode) {
    case 't2i': return { mode };
    case 'i2i': return { mode, strength: Number(snapshot.i2i?.strength), extraNoiseSeed: noiseSeed() };
    case 'enhance': return { mode, magnitude: Number(snapshot.enhance?.magnitude), scale: snapshot.enhance?.scale as 1 | 2 | 'max', ...(Number.isFinite(snapshot.i2i?.strength) ? { strength: snapshot.i2i!.strength } : {}), extraNoiseSeed: noiseSeed() };
    case 'inpaint': return { mode, model: String(snapshot.inpaint?.model ?? ''), strength: Number(snapshot.inpaint?.strength) };
    case 'upscale': return { mode, scale: snapshot.upscale?.scale as 2 | 4 };
    case 'director': return { mode, tool: String(snapshot.director?.tool ?? ''), options: structuredClone((snapshot.director?.options ?? {}) as unknown as Record<string, string | number | boolean | null>) };
  }
}

/** The extra noise seed the request runs with, once it is drawn (batch-service, generation-service): in the snapshot's settings too. */
export function syncInputSettings(snapshot: GenerationSnapshot) {
  const settings = snapshot.inputSnapshot?.settings;
  if (settings && (settings.mode === 'i2i' || settings.mode === 'enhance') && Number.isSafeInteger(snapshot.i2i?.extraNoiseSeed) && snapshot.i2i!.extraNoiseSeed > 0) settings.extraNoiseSeed = snapshot.i2i!.extraNoiseSeed;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp01 = (value: number, fallback: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
/** The fields of a precise reference as the model sends it, or null when the model drops it (no precise references,
 * or an Outfit reference on V4.5): resolveNAIPreciseReferences, per reference, with the values nai-payload.ts sends —
 * strength rounded to 0.01 within the model's maximum, and (V4.5 only) the fidelity its secondary strength stands for. */
export function preciseReferenceFields(reference: Pick<PreciseReferenceItem, 'type' | 'strength' | 'fidelity'>, model: string) {
  const capability = naiPreciseReferenceCapability(model);
  if (!capability || !isPreciseReferenceType(reference.type) || (!capability.outfit && reference.type === 'costume')) return null;
  const base = preciseReferenceBaseType(reference.type), sameOutfit = capability.outfit ? preciseReferenceSameOutfit(reference.type) : null;
  return {
    kind: 'precise' as const,
    type: base === 'costume' ? 'outfit' as const : base === 'character&style' ? 'character_style' as const : base,
    ...(sameOutfit === null ? {} : { sameOutfit }),
    strength: round2(Number.isFinite(reference.strength) ? Math.min(capability.strengthMax, Math.max(0, reference.strength)) : 1),
    ...(capability.fidelity ? { fidelity: round2(1 - round2(clamp01(1 - reference.fidelity, 0))) } : {}),
    fit: capability.preprocess,
  };
}

function finish(snapshot: InputSnapshot, release: () => void): CapturedInputSnapshot {
  if (!validSnapshot(snapshot)) { release(); return fail(`The input record is invalid (${ajv.errorsText(validSnapshot.errors)}).`, 'input.capture_invalid'); }
  return { inputSnapshot: snapshot, release };
}

/** The mask as the top-level record keeps it: a PNG of the original source's size, before the model's latent grid. */
async function sourceSizedMask(mask: Buffer, width: number, height: number): Promise<Buffer> {
  const size = pngSize(mask);
  if (size && size.width === width && size.height === height) return mask;
  try { return await sharp(mask, { limitInputPixels: INPUT_CAPTURE_LIMITS.maxPixels }).resize(width, height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer(); }
  catch { return fail('The mask could not be read for its input record.', 'input.capture_mask'); }
}

/**
 * Queue path: the input record of a reviewed recipe as frozen (freezeReviewedGeneration). The originals are the review's
 * source, mask and preciseReferences:N assets; the request facts its request-source, request-mask and
 * request-reference:N assets. `origins` names their library identities: trusted when the host itself read the bytes
 * from those records (history and reference_preset refs, staged or history_input assets), verified otherwise (the
 * canvas' renderer claims), and `fallback` ({kind:'canvas'} unless given) where there is no standing claim.
 */
export async function captureReviewInputSnapshot(review: PromptReviewInput, frozen: GenerationSnapshot, origins: InputOriginHints | undefined, store: InputCaptureStore, options: { trusted?: boolean; fallback?: InputOrigin } = {}): Promise<CapturedInputSnapshot> {
  const mode = review.mode, trusted = options.trusted === true, fallback = options.fallback ?? CANVAS;
  const asset = (role: string) => review.assets.find(item => item.role === role);
  const { slot, release } = session(store);
  try {
    const snapshot: InputSnapshot = { version: 1, mode, references: [], settings: inputModeSettings(mode, frozen) };
    const source = asset('source');
    if (mode !== 't2i') {
      const bytes = base64Bytes(source?.data);
      if (!bytes?.length) return fail('The recipe has no source image to record.', 'input.capture_source');
      snapshot.source = await slot(bytes, 'source', origins?.source, trusted, fallback, reviewAssetFact(asset('request-source')));
    }
    if (mode === 'inpaint') {
      const bytes = base64Bytes(asset('mask')?.data);
      if (!bytes?.length) return fail('The recipe has no mask to record.', 'input.capture_mask');
      snapshot.mask = await slot(await sourceSizedMask(bytes, snapshot.source!.width, snapshot.source!.height), 'mask', origins?.mask, trusted, CANVAS, reviewAssetFact(asset('request-mask')));
    }
    if (isSeededGeneration(mode)) {
      const model = String(frozen.params?.model ?? '');
      for (const [index, reference] of (frozen.extras?.preciseReferences ?? []).entries()) {
        const fields = preciseReferenceFields(reference, model);
        if (!fields) continue;
        const bytes = base64Bytes(asset(`preciseReferences:${index}`)?.data);
        if (!bytes?.length) return fail(`Precise reference ${index + 1} has no original image to record.`, 'input.capture_reference');
        snapshot.references.push({ ...await slot(bytes, `reference ${index + 1}`, origins?.preciseReferences?.[index], trusted, fallback, reviewAssetFact(asset(`request-reference:${index}`))), ...fields } as InputReferenceSlot);
      }
    }
    return finish(snapshot, release);
  } catch (error) { release(); throw error; }
}

/**
 * Manual path: the input record of one Generate click, from what the click froze — the source bytes as read from its
 * file (the original, before a WebP is decoded), the mask and every reference the request sends. The renderer's
 * origins (request.inputOrigins) are claims: a library origin stands only when the library's original has the same
 * sha256; anything else is the canvas.
 */
export async function captureManualInputSnapshot(args: { mode: GenerationMode; snapshot: GenerationSnapshot; source?: Buffer | null; origins?: InputOriginHints; store: InputCaptureStore }): Promise<CapturedInputSnapshot> {
  const { mode, snapshot: frozen, origins, store } = args;
  const { slot, release } = session(store);
  try {
    const snapshot: InputSnapshot = { version: 1, mode, references: [], settings: inputModeSettings(mode, frozen) };
    if (mode !== 't2i') {
      if (!args.source?.length) return fail('The click has no source image to record.', 'input.capture_source');
      snapshot.source = await slot(args.source, 'source', origins?.source, false, CANVAS);
    }
    if (mode === 'inpaint') {
      const bytes = base64Bytes(frozen.inpaint?.maskBase64);
      if (!bytes?.length) return fail('The click has no mask to record.', 'input.capture_mask');
      snapshot.mask = await slot(await sourceSizedMask(bytes, snapshot.source!.width, snapshot.source!.height), 'mask', origins?.mask, false, CANVAS);
    }
    // The references the manual request sends: Vibe Transfer and precise references in t2i and i2i (manual inpaint,
    // upscale and Director send none), each as its model takes it.
    if (mode === 't2i' || mode === 'i2i') {
      const model = String(frozen.params?.model ?? '');
      if (supportsNAIVibeTransfer(model)) for (const [index, vibe] of (frozen.extras?.vibeImages ?? [] as VibeTransferItem[]).entries()) {
        const bytes = base64Bytes(vibe?.base64);
        if (!bytes?.length) return fail(`Vibe image ${index + 1} has no image to record.`, 'input.capture_reference');
        snapshot.references.push({ ...await slot(bytes, `Vibe image ${index + 1}`, origins?.vibeImages?.[index], false, CANVAS), kind: 'vibe', strength: vibe.strength, infoExtracted: vibe.infoExtracted });
      }
      for (const [index, reference] of (frozen.extras?.preciseReferences ?? []).entries()) {
        const fields = preciseReferenceFields(reference, model);
        if (!fields) continue;
        const bytes = base64Bytes(reference?.base64);
        if (!bytes?.length) return fail(`Precise reference ${index + 1} has no image to record.`, 'input.capture_reference');
        snapshot.references.push({ ...await slot(bytes, `reference ${index + 1}`, origins?.preciseReferences?.[index], false, CANVAS), ...fields } as InputReferenceSlot);
      }
    }
    return finish(snapshot, release);
  } catch (error) { release(); throw error; }
}

/** Whether a value is a complete input record (InputSnapshotSchema). */
export const isInputSnapshot = (value: unknown): value is InputSnapshot => Boolean(validSnapshot(value));

/** The input store blobs a snapshot names (its originals; request facts are never stored). A record that is present
 * but malformed throws: a root scan that cannot read every root must not sweep (the collector skips its round). */
export function inputSnapshotShas(snapshot: InputSnapshot | undefined | null): string[] {
  if (snapshot === undefined || snapshot === null) return [];
  if (!validSnapshot(snapshot)) throw hostError('input_roots_unreadable', 'An unfinished generation names a malformed input record; its input roots cannot be read.', 'input.roots_malformed');
  return snapshotFacts(snapshot).map(fact => fact.sha256);
}

/** The renderer's origin claims, kept only where they have the agreed shape (aligned arrays of at most 32). */
export function parseInputOriginHints(raw: unknown): InputOriginHints | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>, hints: InputOriginHints = {};
  const one = (item: unknown) => item && validOrigin(item) ? structuredClone(item) as InputOrigin : null;
  const list = (items: unknown) => Array.isArray(items) ? items.slice(0, 32).map(one) : undefined;
  const source = one(value.source), mask = one(value.mask);
  if (source) hints.source = source;
  if (mask) hints.mask = mask;
  const vibes = list(value.vibeImages), precise = list(value.preciseReferences);
  if (vibes) hints.vibeImages = vibes;
  if (precise) hints.preciseReferences = precise;
  return hints;
}

/** The fact of a request image the generation built (never stored): its size from the builder, or a PNG's header. */
export function requestImageFact(image: Buffer | string | null | undefined, size?: { width: number; height: number }): InputImageFact | null {
  const bytes = typeof image === 'string' ? base64Bytes(image) : image;
  if (!bytes?.length) return null;
  const dims = size ?? pngSize(bytes);
  const fact = { sha256: sha256(bytes), mimeType: inputMime(bytes), byteLength: bytes.length, width: dims?.width, height: dims?.height };
  return validFact(fact) ? fact as InputImageFact : null;
}

/**
 * The input record with the request images a manual generation built (ipc/nai.ts) and the extra noise seed it used. A
 * request fact the record already has (a queued recipe's, from its review) is kept; precise request images are the
 * prepared references in order, which are the record's precise slots in order (the same model filter).
 */
export function withRequestFacts(snapshot: InputSnapshot | undefined, facts: { source?: InputImageFact | null; mask?: InputImageFact | null; precise?: Array<InputImageFact | null>; extraNoiseSeed?: number }): InputSnapshot | undefined {
  if (!snapshot) return snapshot;
  const next = structuredClone(snapshot);
  if (next.source && !next.source.request && facts.source) next.source.request = facts.source;
  if (next.mask && !next.mask.request && facts.mask) next.mask.request = facts.mask;
  if (facts.precise?.length) {
    let index = 0;
    for (const reference of next.references) if (reference.kind === 'precise') { const fact = facts.precise[index++]; if (fact && !reference.request) reference.request = fact; }
  }
  if ((next.settings.mode === 'i2i' || next.settings.mode === 'enhance') && Number.isSafeInteger(facts.extraNoiseSeed) && facts.extraNoiseSeed! > 0) next.settings.extraNoiseSeed = facts.extraNoiseSeed!;
  return next;
}

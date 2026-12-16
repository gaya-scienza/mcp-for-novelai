/** Bind source images to exact library originals, captured history slots, or short-lived upload tickets.
 * Alpha layers read history originals; geometric masks travel inline with bounded provenance. */
import { createHash } from 'node:crypto';
import { BridgeError } from './bridge-client.mjs';
import { normalizeAssetLibraryRequest } from './asset-library-categories.mjs';
import { assetLibraryHostRequest, assetLibraryResponse } from './asset-library-response.mjs';
import { MASK_LIMITS, decodePngAlpha, sampleCells, validateMaskSpec } from './recipe-masks.mjs';

export const RECIPE_SOURCE_HOST_METHODS = Object.freeze({ image: 'asset_library', stage: 'stage_recipe_input' });
/** Recipe sources the host recipe store accepts (queue-recipe-service IMAGE_TYPES); GIF is refused. */
export const SOURCE_IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
/** Host asset provenance limit (queue-recipe-service RECIPE_ASSET_LIMITS.provenanceBytes). */
export const MASK_PROVENANCE_BYTES = 32 * 1024;
const SOURCE_KEYS = Object.freeze({
  history: ['kind', 'historyId', 'historyRevision', 'assetId'],
  reference_preset: ['kind', 'referenceId', 'referenceRevision'],
  inbox: ['kind', 'file', 'name'],
  history_input: ['kind', 'historyId', 'historyRevision', 'slot', 'index', 'sha256'],
});
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuse = (reason, path, message, extra = {}) => { throw new BridgeError('invalid_arguments', message, { reason, path, ...extra }); };
const identifier = value => typeof value === 'string' && value.length <= 512 && /\S/.test(value);
const directName = name => identifier(name) && name.length <= 255 && !/[\\/:\x00]/.test(name) && name !== '.' && name !== '..';
const positive = n => Number.isSafeInteger(n) && n > 0;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Check every key before file access or a host call. Paths and bytes are never public source identities. */
export function sourceIdentity(value, path = 'source') {
  const invalid = (key, message) => refuse('source_invalid', key ? `${path}.${key}` : path, `${path}${key ? `.${key}` : ''} ${message}`);
  if (!record(value)) invalid('', 'must name a history, reference_preset, inbox or history_input image.');
  if (typeof value.kind !== 'string' || !Object.hasOwn(SOURCE_KEYS, value.kind)) invalid('kind', `must be one of ${Object.keys(SOURCE_KEYS).join(', ')}.`);
  const keys = SOURCE_KEYS[value.kind];
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(key, `is not a field of ${value.kind}.`);
  if (value.kind === 'inbox') {
    if (!directName(value.file)) invalid('file', 'must be a direct filename in novelai/library-inbox.');
    if (value.name !== undefined && !directName(value.name)) invalid('name', 'must be a filename, not a path.');
  } else if (value.kind === 'reference_preset') {
    if (!identifier(value.referenceId)) invalid('referenceId', 'must be the exact reference preset id.');
    if (!positive(value.referenceRevision)) invalid('referenceRevision', 'must be a positive integer.');
  } else {
    if (!identifier(value.historyId)) invalid('historyId', 'must be the exact history id from asset_library.');
    if (!positive(value.historyRevision)) invalid('historyRevision', 'must be a positive integer.');
    if (value.kind === 'history') {
      if (!identifier(value.assetId)) invalid('assetId', 'must be the registered original assetId.');
    } else {
      if (!['source', 'mask', 'reference'].includes(value.slot) || (path === 'mask' && value.slot !== 'mask')) invalid('slot', path === 'mask' ? 'must be mask.' : 'must be source, mask or reference.');
      if (value.index !== undefined && (value.slot !== 'reference' || !Number.isSafeInteger(value.index) || value.index < 0 || value.index > 31)) invalid('index', 'is a reference index (0–31) only.');
      if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) invalid('sha256', 'must match the captured input hash.');
    }
  }
  return Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
}

/** The host's history-image reader is busy (image_busy, or any other *_busy code): a temporary refusal, not an identity fact. */
export const historyImageBusy = code => typeof code === 'string' && /_busy$/.test(code);
/** The read did not complete (client unreachable, timed out, cancelled or garbled reply): says nothing about the identity. */
const TRANSPORT_CODES = new Set(['unavailable', 'invalid_connection', 'timeout', 'aborted', 'invalid_response']);
const transportFailure = code => TRANSPORT_CODES.has(code) || /^http_\d+$/.test(code);

/** Next steps distinguish a busy reader or transport failure from an identity refusal. */
export function historyImageReadMessage(path, error, kind = 'history') {
  const image = `The ${kind} image at ${path}`;
  if (historyImageBusy(error.code)) return `${image} could not be read now: the client is busy with other history-image reads, most likely from another session (${error.message}). Nothing was saved and the identity was not checked. Retry the same call in a moment.`;
  if (transportFailure(error.code)) return `${image} could not be read (${error.message}). Nothing was saved; the read did not complete, so this says nothing about the identity. Retry the same call once the client is reachable.`;
  return `${image} could not be read (${error.message}). Nothing was saved; check the identity with asset_library.`;
}

export function libraryIdentity(image) {
  if (image.kind === 'reference_preset') return { kind: 'reference_preset', id: image.referenceId, revision: image.referenceRevision };
  if (image.kind === 'history') return { kind: 'history', id: image.historyId, revision: image.historyRevision, assetId: image.assetId };
  return null;
}
export const historyInputIdentity = image => ({ id: image.historyId, revision: image.historyRevision, slot: image.slot,
  ...(image.index !== undefined && { index: image.index }) });

async function readLibraryImage(bridge, identity, variant, path, signal) {
  const input = identity.kind === 'history_input';
  const request = normalizeAssetLibraryRequest(input
    ? { action: 'input-image', kind: 'history', ...historyInputIdentity(identity), variant }
    : { action: 'image', ...libraryIdentity(identity), variant });
  const { kind, ...fields } = identity;
  const at = { path, ...fields, saved: false };
  let reply;
  try { reply = await bridge.call(RECIPE_SOURCE_HOST_METHODS.image, assetLibraryHostRequest(request), signal); }
  catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    throw new BridgeError(error.code, historyImageReadMessage(path, error, kind), { ...at, ...(record(error.details) ? { hostDetails: error.details } : {}) });
  }
  let image;
  try { image = assetLibraryResponse(request, reply); }
  catch { throw new BridgeError('invalid_response', `The asset library returned an image for ${path} that does not match the requested identity or is not a valid bounded image. Nothing was saved.`, at); }
  if (input && image.sourceSha256 !== identity.sha256) refuse('source_hash_mismatch', `${path}.sha256`, `The captured ${identity.slot} hash differs from the requested sha256. Read the history again. Nothing was saved.`);
  return image;
}

function checkImage(mimeType, orientation, path) {
  if (!SOURCE_IMAGE_TYPES.includes(mimeType))
    refuse('source_unsupported_type', path, `The source is ${mimeType}; recipe sources must be PNG, JPEG or WebP. Nothing was saved.`, { source: { mimeType } });
  if (orientation !== undefined && orientation !== 1)
    refuse('source_orientation_unsupported', path, `The source carries EXIF orientation ${orientation} (rotated or mirrored). Apply the rotation locally and save an upright copy without the orientation tag, for example as PNG. Nothing was saved.`, { source: { orientation } });
}

/** A stage is memory-only even on preview. Bind its ticket to the file read here, never to caller-supplied facts. */
export async function stageRecipeInput(bridge, { file, name }, { signal, readInputFile, path }) {
  if (!directName(file) || (name !== undefined && !directName(name))) refuse('source_invalid', path, 'Use a direct filename, not a path.');
  let bytes;
  try { bytes = await readInputFile(file); }
  catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError('invalid_input', `Cannot read ${path} ${JSON.stringify(name ?? file)}. Choose an ordinary image file (no links) of at most 20 MiB.`, { path });
  }
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 20 * 1024 * 1024) refuse('source_invalid', path, 'The image must be nonempty and at most 20 MiB.');
  const reply = await bridge.call(RECIPE_SOURCE_HOST_METHODS.stage, { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'), ...(name && { originalName: name }) }, signal);
  if (!identifier(reply?.ticket) || reply.ticket.length > 256 || !positive(reply.width) || !positive(reply.height) || reply.width * reply.height > 32_000_000
    || reply.sha256 !== sha256(bytes) || reply.byteLength !== bytes.length) throw new BridgeError('invalid_response', `The staged image for ${path} does not match the input. Nothing was saved.`);
  const { ticket, width, height, mimeType, byteLength, sha256: hash } = reply;
  return { ticket, width, height, mimeType, byteLength, sha256: hash, orientation: reply.orientation };
}

export async function readSourceMetadata(bridge, identity, { signal, readInputFile, path = 'source' } = {}) {
  if (identity.kind === 'inbox') {
    const { orientation, ...staged } = await stageRecipeInput(bridge, identity, { signal, readInputFile, path });
    checkImage(staged.mimeType, orientation, path);
    return { ...identity, ...staged };
  }
  const image = await readLibraryImage(bridge, identity, 'thumbnail', path, signal);
  checkImage(image.sourceMimeType, image.sourceOrientation, path);
  return { ...identity, mimeType: image.sourceMimeType, width: image.sourceWidth, height: image.sourceHeight, byteLength: image.sourceByteLength, sha256: image.sourceSha256 };
}

/** Verify the captured PNG and the original-size grid without re-encoding one pixel. */
export async function readHistoryMask(bridge, identity, source, signal) {
  const image = await readLibraryImage(bridge, identity, 'original', 'mask', signal);
  const { width, height, mimeType, byteLength } = image;
  if (mimeType !== 'image/png' || byteLength > MASK_LIMITS.maskPngBytes || width !== source.width || height !== source.height)
    refuse('mask_size_mismatch', 'mask', 'A replay mask must be an original PNG (≤4 MiB) of exactly the source size.');
  const decoded = decodePngAlpha(Buffer.from(image.data, 'base64'), { path: 'mask', mask: true });
  if (width !== decoded.width || height !== decoded.height) refuse('mask_size_mismatch', 'mask', 'The PNG dimensions differ from the source.');
  const { selected, total, bbox } = sampleCells(decoded.selection, width, height);
  if (!selected) throw new BridgeError('mask_empty', `The captured mask selects 0 of ${total} latent cells. Nothing was saved.`);
  return { ...identity, width, height, mimeType, byteLength, spec: identity, selectedCells: selected, totalCells: total, bboxCells: bbox, readback: { layers: [] } };
}

/** Raw PNG bytes of every alpha layer's history original, in alphaRefs order. */
export async function readAlphaImages(bridge, alphaRefs, { signal } = {}) {
  const images = [];
  for (const ref of alphaRefs) {
    const path = `mask.layers[${ref.layer}].alpha`;
    const image = await readLibraryImage(bridge, { kind: 'history', ...ref }, 'original', path, signal);
    if (image.mimeType !== 'image/png') refuse('alpha_not_png', path, `${path}: the alpha image is ${image.mimeType}; alpha layers need a PNG history original (for example a Director bg-removal or V5 transparent-background result).`);
    images.push(Buffer.from(image.data, 'base64'));
  }
  return images;
}

const roundCoordinate = units => units === 'fraction' ? value => Math.round(value * 1e4) / 1e4 || 0 : value => Math.round(value) || 0;
function roundShape(shape, round) {
  if (shape.type === 'rect') return { type: 'rect', x: round(shape.x), y: round(shape.y), width: round(shape.width), height: round(shape.height) };
  if (shape.type === 'ellipse') return { type: 'ellipse', cx: round(shape.cx), cy: round(shape.cy), rx: round(shape.rx), ry: round(shape.ry) };
  const points = shape.points.map(([x, y]) => [round(x), round(y)]);
  return shape.type === 'polygon' ? { type: 'polygon', points } : { type: 'stroke', points, widthPx: shape.widthPx };
}

/**
 * Structural validation (no host call), then coordinates rounded — fraction to 4 decimals, px to whole
 * pixels; widthPx, growPx and thresholds are kept — and validated again. Returns validateMaskSpec's result
 * for the rounded spec: {spec, alphaRefs, warnings}. A shape that rounding made invalid (for example a
 * 0.3 px wide rect) is refused with its path.
 */
export function prepareMaskSpec(raw) {
  const { spec } = validateMaskSpec(raw);
  const round = roundCoordinate(spec.units);
  const rounded = { units: spec.units, layers: spec.layers.map(layer => layer.shape ? { ...layer, shape: roundShape(layer.shape, round) } : layer) };
  try { return validateMaskSpec(rounded); }
  catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    throw new BridgeError(error.code, `${error.message} (after rounding ${spec.units === 'fraction' ? 'fraction coordinates to 4 decimals' : 'px coordinates to whole pixels'})`, error.details);
  }
}

/**
 * Provenance stored with the mask asset: {spec, selectedCells, totalCells, bboxCells, layers} when it fits the
 * host's 32 KiB, otherwise only {specSha256, specJsonBytes, layers} (sha256 and UTF-8 size of JSON.stringify(spec)).
 */
export function maskProvenance(built) {
  const layers = built.readback.layers;
  const full = { spec: built.spec, selectedCells: built.selectedCells, totalCells: built.totalCells, bboxCells: built.bboxCells, layers };
  if (Buffer.byteLength(JSON.stringify(full)) <= MASK_PROVENANCE_BYTES) return full;
  const json = JSON.stringify(built.spec);
  return { specSha256: sha256(json), specJsonBytes: Buffer.byteLength(json), layers };
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const bbox = value => record(value) && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0) ? { x: value.x, y: value.y, width: value.width, height: value.height } : null;
const layerList = value => Array.isArray(value) && value.length <= MASK_LIMITS.layers && value.every(layer => record(layer) && ['add', 'subtract'].includes(layer.op) && typeof layer.kind === 'string' && count(layer.cells) !== null)
  ? value.map(({ op, kind, cells }) => ({ op, kind, cells })) : null;

/**
 * Mask readback (design-addendum §1.7) from the stored mask asset and its stored provenance; fields the
 * provenance does not hold are null. `built` (prepare and preview only) supplies the full spec and counts.
 */
export function maskReadback(asset, provenance, built = null) {
  const stored = record(provenance) ? provenance : {};
  const omitted = typeof stored.specSha256 === 'string' && /^[a-f0-9]{64}$/.test(stored.specSha256);
  return {
    sha256: asset?.sha256 ?? null, width: asset?.width ?? null, height: asset?.height ?? null,
    selectedCells: built ? built.selectedCells : count(stored.selectedCells), totalCells: built ? built.totalCells : count(stored.totalCells),
    bboxCells: built ? built.bboxCells : bbox(stored.bboxCells), layers: built ? built.readback.layers : layerList(stored.layers),
    spec: built ? built.spec : record(stored.spec) ? stored.spec : null,
    ...(omitted ? { specStored: false, specSha256: stored.specSha256, specJsonBytes: count(stored.specJsonBytes) } : {}),
  };
}

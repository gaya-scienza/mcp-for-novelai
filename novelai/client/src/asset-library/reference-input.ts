import { useAppStore } from '../store';
import {
  supportsNAIPreciseReference, supportsNAIVibeTransfer,
  type InputOrigin, type InputReferenceSlot, type InputSnapshot, type PreciseReferenceType, type I2IParams, type NAIInpaintModel,
} from '../types';
import { actionImageBytes, imageFromAssetDetail, stageImageInput, type ActionImage } from '../app/ImageActions';
import type { GenerationSourceMode } from '../workspace/source-selection';
import type { AssetDetail, AssetItem, AssetLibraryApi } from './types';
import { snapshotPreciseType } from '../library/reference-params';
export { snapshotPreciseType };

/**
 * 参考图 and history images on the canvas with their origin (the input snapshot of the next image names where each
 * input came from): a reference_preset as a Precise or Vibe reference with its own values, a history image as a
 * reference or a source, and the inputs an image recorded (its inputSnapshot) put back with the values it used.
 * Adding a reference never touches the prompt, the source or the other references.
 */

export type ReferenceUse = 'precise' | 'vibe';

/** A refusal with the reason the window renders in its language (src/host-errors/library.ts library.apply_*). */
const refused = (reason: string, message: string) => Object.assign(new Error(message), { code: 'apply_refused', reason });

export const fileOrigin = (pathOrName?: string): InputOrigin => {
  const name = (pathOrName ?? '').split(/[\\/]/).pop() ?? '';
  return name ? { kind: 'file', name } : { kind: 'file' };
};
export const referencePresetOrigin = (item: Pick<AssetItem, 'id' | 'revision' | 'name' | 'payload'>): InputOrigin =>
  ({ kind: 'reference_preset', id: item.id, revision: item.revision, name: String(item.payload?.name ?? item.name ?? ''), group: String(item.payload?.group ?? '') });
export const historyOrigin = (item: Pick<AssetItem, 'id' | 'revision' | 'name'>, assetId: string): InputOrigin =>
  ({ kind: 'history', id: item.id, revision: item.revision, assetId, ...(item.name && item.name !== item.id ? { name: item.name } : {}) });
/** The origin of a library image used on the canvas (a history image needs its registered original). */
export function libraryImageOrigin(item: AssetItem, assetId?: string): InputOrigin | undefined {
  if (item.kind === 'reference_preset') return referencePresetOrigin(item);
  if (item.kind === 'history') { const id = assetId ?? item.preview?.assetId; return id ? historyOrigin(item, id) : undefined; }
  return undefined;
}

// ── Reading the images ───────────────────────────────────────────────────────
export interface InputImageData { mimeType: string; data: string; width: number; height: number; sha256: string; byteLength: number }
export type InputSlotName = 'source' | 'mask' | 'reference';
/** The asset_library input-image request of one recorded input of a history image. */
export function inputImageRequest(history: Pick<AssetItem, 'id' | 'revision'>, slot: InputSlotName, index: number | undefined, variant: 'thumbnail' | 'original') {
  return { action: 'input-image', kind: 'history', id: history.id, revision: history.revision, slot, ...(index !== undefined ? { index } : {}), variant };
}
export const inputImageUrl = (image: Pick<InputImageData, 'mimeType' | 'data'>) => `data:${image.mimeType};base64,${image.data}`;
export function readInputImage(api: AssetLibraryApi, history: Pick<AssetItem, 'id' | 'revision'>, slot: InputSlotName, index: number | undefined, variant: 'thumbnail' | 'original') {
  return api.assetLibrary(inputImageRequest(history, slot, index, variant)) as Promise<InputImageData>;
}

interface CanvasImage { base64: string; previewUrl: string; width?: number; height?: number }
async function readPresetImage(item: AssetItem): Promise<CanvasImage> {
  const result = await window.naiDesktop.readReferencePreset(item.id);
  if (!result.ok || !result.preset || !result.base64) throw (result as { reason?: unknown }).reason ? Object.assign(new Error(result.message || 'The reference image could not be read.'), result) : refused('library.apply_reference_unreadable', 'The reference image could not be read.');
  if (item.payload?.filePath && item.payload.filePath !== result.preset.filePath) throw refused('library.apply_reference_changed', 'The image this version recorded has changed and the current one is not used in its place; check the item first.');
  const mime = /\.jpe?g$/i.test(result.preset.filePath) ? 'image/jpeg' : /\.webp$/i.test(result.preset.filePath) ? 'image/webp' : 'image/png';
  return { base64: result.base64, previewUrl: result.preset.fileUrl || `data:${mime};base64,${result.base64}`, width: result.preset.width, height: result.preset.height };
}
async function readDetailImage(detail: AssetDetail): Promise<CanvasImage & { assetId?: string }> {
  const image = imageFromAssetDetail(detail);
  if (!image) throw refused('library.apply_reference_unreadable', 'The image could not be read.');
  const { data, mimeType } = await actionImageBytes(image);
  return { base64: data, previewUrl: `data:${mimeType};base64,${data}`, width: image.width, height: image.height, assetId: image.assetId };
}

// ── Adding references ────────────────────────────────────────────────────────
function ensureSupported(use: ReferenceUse) {
  const model = useAppStore.getState().params.model;
  if (use === 'vibe' ? !supportsNAIVibeTransfer(model) : !supportsNAIPreciseReference(model)) {
    throw use === 'vibe' ? refused('library.apply_model_no_vibe', 'The current model does not support Vibe Transfer; choose a model that does first.')
      : refused('library.apply_model_no_precise', 'The current model does not support precise references; choose a model that does first.');
  }
}
export interface PreciseValues { type: PreciseReferenceType; strength: number; fidelity: number }
export interface VibeValues { strength: number; infoExtracted: number }
export const DEFAULT_PRECISE: PreciseValues = { type: 'character', strength: 1, fidelity: 1 };
export const DEFAULT_VIBE: VibeValues = { strength: 1, infoExtracted: 1 };

function addToCanvas(image: CanvasImage, use: ReferenceUse, values: PreciseValues | VibeValues, origin: InputOrigin | undefined) {
  const store = useAppStore.getState(), id = crypto.randomUUID();
  const common = { id, previewUrl: image.previewUrl, base64: image.base64, ...(origin ? { origin } : {}) };
  if (use === 'vibe') { const vibe = values as VibeValues; store.addVibeImage({ ...common, strength: Math.min(1, vibe.strength), infoExtracted: vibe.infoExtracted }); }
  else {
    const precise = values as PreciseValues;
    store.addPreciseReference({ ...common, type: precise.type, strength: precise.strength, fidelity: precise.fidelity, informationExtracted: 1, ...(image.width && image.height ? { srcWidth: image.width, srcHeight: image.height } : {}) });
  }
}

/** The values a 参考图 is added with: its own when used as saved, else the defaults of the other mode. */
export function presetValues(item: Pick<AssetItem, 'payload'>, use: ReferenceUse): PreciseValues | VibeValues {
  const payload = item.payload ?? {}, own = (payload.kind === 'vibe' ? 'vibe' : 'precise') === use;
  if (use === 'vibe') return own ? { strength: Number(payload.strength ?? 1), infoExtracted: Number(payload.infoExtracted ?? 1) } : DEFAULT_VIBE;
  return own ? { type: payload.preciseType ?? 'character', strength: Number(payload.strength ?? 1), fidelity: Number(payload.fidelity ?? 1) } : DEFAULT_PRECISE;
}

/**
 * Adds a 参考图 (its saved values, or as the other mode) or a history image (Precise: character, strength 1) to the
 * canvas's references, with its origin. detail: the history image's read (its registered original), when known.
 */
export async function addLibraryImageReference(api: AssetLibraryApi, item: AssetItem, use?: ReferenceUse, detail?: AssetDetail): Promise<ReferenceUse> {
  if (item.kind === 'reference_preset') {
    const chosen = use ?? (item.payload?.kind === 'vibe' ? 'vibe' : 'precise');
    ensureSupported(chosen);
    const image = await readPresetImage(item);
    ensureSupported(chosen);
    addToCanvas({ ...image, width: image.width ?? item.payload?.width, height: image.height ?? item.payload?.height }, chosen, presetValues(item, chosen), referencePresetOrigin(item));
    return chosen;
  }
  if (item.kind !== 'history') throw refused('library.apply_no_entry', 'Use this item from its own place on the canvas.');
  const chosen = use ?? 'precise';
  ensureSupported(chosen);
  const read = detail ?? await api.assetLibrary({ action: 'ui-read', kind: 'history', id: item.id }) as AssetDetail;
  const image = await readDetailImage(read);
  ensureSupported(chosen);
  addToCanvas(image, chosen, chosen === 'vibe' ? DEFAULT_VIBE : DEFAULT_PRECISE, libraryImageOrigin(read.item, image.assetId));
  return chosen;
}

/** Stages a 参考图 or a history image as the canvas's source of a mode, with its origin. */
export async function stageLibraryImage(api: AssetLibraryApi, item: AssetItem, mode: GenerationSourceMode, detail?: AssetDetail) {
  const read = detail ?? await api.assetLibrary({ action: 'ui-read', kind: item.kind, id: item.id }) as AssetDetail;
  const image: ActionImage | null = imageFromAssetDetail(read);
  if (!image) throw refused('library.image_none', 'This record has no image to read.');
  await stageImageInput(image, mode, libraryImageOrigin(read.item, image.assetId));
}

// ── Recorded inputs (inputSnapshot) ─────────────────────────────────────────────
function slotFile(image: InputImageData, name: string) {
  const bytes = Uint8Array.from(atob(image.data), character => character.charCodeAt(0));
  return new File([bytes], name, { type: image.mimeType });
}
function slotValues(slot: InputReferenceSlot): [ReferenceUse, PreciseValues | VibeValues] {
  return slot.kind === 'vibe' ? ['vibe', { strength: slot.strength, infoExtracted: slot.infoExtracted }] : ['precise', { type: snapshotPreciseType(slot), strength: slot.strength, fidelity: slot.fidelity ?? 1 }];
}
const slotName = (origin: InputOrigin) => origin.kind === 'reference_preset' ? origin.name : origin.kind === 'history' || origin.kind === 'file' ? origin.name : undefined;

/** One recorded reference back on the canvas: its original image, the type and strength it was used with, its origin. */
export async function addInputReference(api: AssetLibraryApi, history: Pick<AssetItem, 'id' | 'revision'>, slot: InputReferenceSlot, index: number) {
  const [use, values] = slotValues(slot);
  ensureSupported(use);
  const image = await readInputImage(api, history, 'reference', index, 'original');
  addToCanvas({ base64: image.data, previewUrl: inputImageUrl(image), width: image.width, height: image.height }, use, values, slot.origin);
  return use;
}

const SOURCE_MODES = new Set<GenerationSourceMode>(['i2i', 'inpaint', 'enhance', 'upscale', 'director']);
/** The recorded source back as the source of its mode (Txt2Img images have none). */
export async function stageInputSource(api: AssetLibraryApi, history: Pick<AssetItem, 'id' | 'revision'>, snapshot: Pick<InputSnapshot, 'mode' | 'source'>, mode?: GenerationSourceMode) {
  if (!snapshot.source) return false;
  const target = mode ?? (SOURCE_MODES.has(snapshot.mode as GenerationSourceMode) ? snapshot.mode as GenerationSourceMode : 'i2i');
  const image = await readInputImage(api, history, 'source', undefined, 'original');
  await stageImageInput(slotFile(image, slotName(snapshot.source.origin) || 'source.png'), target, snapshot.source.origin);
  return true;
}

/**
 * 恢复本次输入: the references this image used replace the canvas's (same order, values and origins), its source is
 * staged for its mode (undo from that toast), its mode settings and, for inpaint, its mask come back. The prompt and
 * the parameters stay as they are (套用提示词和参数 does those).
 */
export async function restoreInputSnapshot(api: AssetLibraryApi, history: Pick<AssetItem, 'id' | 'revision'>, snapshot: InputSnapshot) {
  const images: InputImageData[] = [];
  for (let index = 0; index < snapshot.references.length; index++) images.push(await readInputImage(api, history, 'reference', index, 'original'));
  const store = useAppStore.getState();
  store.clearVibeImages(); store.clearPreciseReferences();
  snapshot.references.forEach((slot, index) => { const [use, values] = slotValues(slot); const image = images[index]; addToCanvas({ base64: image.data, previewUrl: inputImageUrl(image), width: image.width, height: image.height }, use, values, slot.origin); });
  const staged = snapshot.mode !== 't2i' ? await stageInputSource(api, history, snapshot) : false;
  const settings = snapshot.settings, state = useAppStore.getState();
  if (settings.mode === 'i2i') useAppStore.setState({ i2iParams: { ...state.i2iParams, strength: settings.strength, extraNoiseSeed: settings.extraNoiseSeed } satisfies I2IParams });
  if (settings.mode === 'enhance') useAppStore.setState({ enhanceMagnitude: settings.magnitude, enhanceScale: settings.scale, i2iParams: { ...state.i2iParams, ...(settings.strength !== undefined ? { strength: settings.strength } : {}), extraNoiseSeed: settings.extraNoiseSeed } } as never);
  if (settings.mode === 'inpaint') { state.setInpaintModel(settings.model as NAIInpaintModel); state.setInpaintStrength(settings.strength); }
  if (settings.mode === 'upscale') state.setUpscaleScale(settings.scale);
  if (staged && snapshot.mode === 'inpaint' && snapshot.mask && snapshot.source && snapshot.mask.width === snapshot.source.width && snapshot.mask.height === snapshot.source.height) {
    const mask = await readInputImage(api, history, 'mask', undefined, 'original');
    useAppStore.getState().setInpaintMask(mask.data);
  }
  return { references: snapshot.references.length, source: staged };
}

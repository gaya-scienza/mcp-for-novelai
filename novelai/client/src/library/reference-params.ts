import type { UiText } from '../ui/i18n';
import type { UiStringKey } from '../ui/strings';
import {
  isPreciseReferenceType, MAX_PRECISE_REFERENCE_STRENGTH, preciseReferenceBaseType, preciseReferenceSameOutfit, preciseReferenceTypeOf,
  type InputReferenceSlot, type PreciseReferenceBaseType, type PreciseReferenceType,
} from '../types';

/**
 * The reference values a 参考图 carries (its default use on the canvas): Precise (V5: four kinds, the same-outfit
 * switch on Character and Character & style, strength 0–5, fidelity) or Vibe (strength and information 0–1).
 * Shared by the add dialog, the detail drawer and the canvas's quick save.
 */
export type ReferenceKind = 'precise' | 'vibe';
export interface ReferenceParams { kind: ReferenceKind; preciseType: PreciseReferenceType; strength: number; fidelity: number; infoExtracted: number }
export const DEFAULT_REFERENCE_PARAMS: ReferenceParams = { kind: 'precise', preciseType: 'character', strength: 1, fidelity: 1, infoExtracted: 1 };
export const PRECISE_STRENGTH_MAX = MAX_PRECISE_REFERENCE_STRENGTH;
export const PRECISE_STRENGTH_STEP = 0.05;
export const PRECISE_BASE_TYPES: readonly PreciseReferenceBaseType[] = ['costume', 'character', 'style', 'character&style'];

const clamp = (value: unknown, max: number, fallback: number) => { const number = Number(value); return Number.isFinite(number) ? Math.min(max, Math.max(0, number)) : fallback; };
/** Rounds to the slider's step (no 1.8000000000000003 in a saved preset). */
export const roundStrength = (value: number) => Math.round(value * 100) / 100;

/** The values of a reference_preset payload, clamped to their ranges. */
export function referenceParamsOf(payload: Record<string, any> | null | undefined): ReferenceParams {
  const kind: ReferenceKind = payload?.kind === 'vibe' ? 'vibe' : 'precise';
  return {
    kind, preciseType: isPreciseReferenceType(payload?.preciseType) ? payload!.preciseType : 'character',
    strength: clamp(payload?.strength, kind === 'vibe' ? 1 : PRECISE_STRENGTH_MAX, 1), fidelity: clamp(payload?.fidelity, 1, 1), infoExtracted: clamp(payload?.infoExtracted, 1, 1),
  };
}

/** A kind switch keeps what still fits: a Precise strength above 1 comes back to 1 for Vibe. */
export function withReferenceKind(params: ReferenceParams, kind: ReferenceKind): ReferenceParams {
  return kind === params.kind ? params : { ...params, kind, strength: kind === 'vibe' ? Math.min(1, params.strength) : params.strength };
}

/** The asset_library patch of the values (create / update of a reference_preset). */
export function referenceParamsPatch(params: ReferenceParams) {
  return {
    referenceKind: params.kind, preciseType: params.preciseType, strength: roundStrength(params.strength),
    fidelity: roundStrength(params.fidelity), infoExtracted: roundStrength(params.infoExtracted),
  };
}

const BASE_KEYS: Record<PreciseReferenceBaseType, UiStringKey> = { costume: 'rf.type.costume', character: 'rf.type.character', style: 'rf.type.style', 'character&style': 'rf.type.both' };
/** A Precise type in words: its kind, and the outfit switch when it has one (角色 · 同套服装). */
export function preciseTypeLabel(t: UiText, type: PreciseReferenceType) {
  const base = preciseReferenceBaseType(type), same = preciseReferenceSameOutfit(type);
  return same ? `${t(BASE_KEYS[base])} · ${t('rf.sameOutfitShort')}` : t(BASE_KEYS[base]);
}
export const preciseBaseLabel = (t: UiText, base: PreciseReferenceBaseType) => t(BASE_KEYS[base]);
const fixed = (value: unknown) => { const number = Number(value); return Number.isFinite(number) ? String(roundStrength(number)) : '—'; };

/** One line of a reference's values: 精准参考 · 服装 · 强度 1.8 · 保真 1 / 氛围参考 · 强度 1 · 信息 1. */
export function referenceSummary(payload: Record<string, any> | null | undefined, t: UiText) {
  if (payload?.kind === 'vibe') return [t('rf.vibe'), t('rf.v.strength', { v: fixed(payload.strength) }), t('rf.v.info', { v: fixed(payload.infoExtracted) })].join(' · ');
  const type = isPreciseReferenceType(payload?.preciseType) ? payload!.preciseType : 'character';
  return [t('rf.precise'), preciseTypeLabel(t, type), t('rf.v.strength', { v: fixed(payload?.strength) }), t('rf.v.fidelity', { v: fixed(payload?.fidelity) })].join(' · ');
}

/** The canvas type of a recorded Precise slot (its kind and outfit switch). */
export function snapshotPreciseType(slot: Pick<Extract<InputReferenceSlot, { kind: 'precise' }>, 'type' | 'sameOutfit'>): PreciseReferenceType {
  if (slot.type === 'outfit') return 'costume';
  if (slot.type === 'style') return 'style';
  if (slot.type === 'character_style') return preciseReferenceTypeOf('character&style', slot.sameOutfit);
  return preciseReferenceTypeOf('character', slot.sameOutfit);
}

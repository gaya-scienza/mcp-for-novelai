import type { InputImageSlot, InputModeSettings, InputOrigin, InputReferenceSlot, InputSnapshot } from '../types';
import type { UiText } from '../ui/i18n';
import { preciseTypeLabel, snapshotPreciseType } from './reference-params';

/** What the recorded inputs of a history image (its inputSnapshot) and the canvas's inputs say in words. Pure. */
export function hasInputSnapshot(snapshot: unknown): snapshot is InputSnapshot {
  const value = snapshot as InputSnapshot | undefined;
  return !!value && typeof value === 'object' && (!!value.source || !!value.mask || (Array.isArray(value.references) && value.references.length > 0));
}

const num = (value: number) => String(Math.round(value * 100) / 100);

/** What the source was used as: 底图 · 图生图 0.32. */
export function sourceSlotLabel(t: UiText, settings: InputModeSettings | undefined, mode: InputSnapshot['mode']) {
  const strength = settings && 'strength' in settings && typeof settings.strength === 'number' ? ` ${num(settings.strength)}` : settings?.mode === 'upscale' ? ` ${settings.scale}×` : '';
  return `${t('in.source')} · ${t(`mode.${mode}` as 'mode.t2i')}${strength}`;
}
/** What a reference was used as: 精准参考 · 服装 · 强度 1.8 / 氛围参考 · 强度 1 · 信息 1. */
export function referenceSlotLabel(t: UiText, slot: InputReferenceSlot) {
  if (slot.kind === 'vibe') return [t('rf.vibe'), t('rf.v.strength', { v: num(slot.strength) }), t('rf.v.info', { v: num(slot.infoExtracted) })].join(' · ');
  return [t('rf.precise'), preciseTypeLabel(t, snapshotPreciseType(slot)), t('rf.v.strength', { v: num(slot.strength) }), ...(slot.fidelity !== undefined && slot.fidelity !== 1 ? [t('rf.v.fidelity', { v: num(slot.fidelity) })] : [])].join(' · ');
}
/** Where an input came from: 参考图：MK III（钢铁勇士） / 本地文件：crop.png / 历史图片 / 工作台. */
export function originLabel(t: UiText, origin: InputOrigin) {
  if (origin.kind === 'reference_preset') return origin.group ? t('in.from.presetGroup', { name: origin.name, group: origin.group }) : t('in.from.preset', { name: origin.name });
  if (origin.kind === 'history') return origin.name ? t('in.from.history', { name: origin.name }) : t('in.from.historyUnnamed');
  if (origin.kind === 'file') return origin.name ? t('in.from.file', { name: origin.name }) : t('in.from.fileUnnamed');
  return t('in.from.canvas');
}
/** The size the request sent when it differs from the recorded image (V5 crops a reference to its bucket). */
export function croppedSize(slot: InputImageSlot) {
  const request = slot.request;
  return request && (request.width !== slot.width || request.height !== slot.height) ? `${request.width}×${request.height}` : '';
}

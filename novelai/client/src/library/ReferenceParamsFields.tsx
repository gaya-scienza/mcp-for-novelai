import { Field, Seg, Toggle } from '../ui';
import { useUiText } from '../ui/i18n';
import { SliderField } from '../canvas/controls';
import { preciseReferenceBaseType, preciseReferenceSameOutfit, preciseReferenceTypeOf, type PreciseReferenceBaseType } from '../types';
import { PRECISE_BASE_TYPES, PRECISE_STRENGTH_MAX, PRECISE_STRENGTH_STEP, preciseBaseLabel, roundStrength, withReferenceKind, type ReferenceKind, type ReferenceParams } from './reference-params';

/**
 * The value fields: mode (Precise / Vibe), the Precise kind with its outfit switch, strength (Precise 0–5 in steps of
 * 0.05, Vibe 0–1), fidelity or information extracted.
 */
export function ReferenceParamsFields({ value, onChange, kindLocked = false, testId = 'ref-params' }: { value: ReferenceParams; onChange(next: ReferenceParams): void; kindLocked?: boolean; testId?: string }) {
  const { t } = useUiText();
  const vibe = value.kind === 'vibe';
  const base = preciseReferenceBaseType(value.preciseType), same = preciseReferenceSameOutfit(value.preciseType);
  const set = (patch: Partial<ReferenceParams>) => onChange({ ...value, ...patch });
  return <div className="lib-refp" data-testid={testId}>
    {!kindLocked && <Field label={t('rf.kind')}><Seg<ReferenceKind> full size="sm" label={t('rf.kind')} value={value.kind} onChange={kind => onChange(withReferenceKind(value, kind))}
      options={[{ value: 'precise', label: t('rf.precise') }, { value: 'vibe', label: t('rf.vibe') }]} /></Field>}
    {!vibe && <Field label={t('rf.type')}><Seg<PreciseReferenceBaseType> full size="sm" label={t('rf.type')} value={base}
      onChange={next => { if (next !== base) set({ preciseType: preciseReferenceTypeOf(next) }); }} options={PRECISE_BASE_TYPES.map(option => ({ value: option, label: preciseBaseLabel(t, option) }))} /></Field>}
    {!vibe && same !== null && <label className="lib-refp-toggle" title={t('rf.sameOutfitTip')}><span>{t('rf.sameOutfit')}</span>
      <Toggle checked={same} label={t('rf.sameOutfit')} onChange={checked => set({ preciseType: preciseReferenceTypeOf(base, checked) })} /></label>}
    <SliderField label={t('rf.strength')} value={value.strength} min={0} max={vibe ? 1 : PRECISE_STRENGTH_MAX} step={vibe ? 0.01 : PRECISE_STRENGTH_STEP} onChange={strength => set({ strength: roundStrength(strength) })} testId={`${testId}-strength`} />
    {vibe ? <SliderField label={t('rf.info')} value={value.infoExtracted} min={0} max={1} step={0.01} onChange={infoExtracted => set({ infoExtracted: roundStrength(infoExtracted) })} testId={`${testId}-info`} />
      : <SliderField label={t('rf.fidelity')} value={value.fidelity} min={0} max={1} step={0.01} onChange={fidelity => set({ fidelity: roundStrength(fidelity) })} testId={`${testId}-fidelity`} />}
  </div>;
}

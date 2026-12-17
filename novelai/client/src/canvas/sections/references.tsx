import { useRef, useState, type DragEvent } from 'react';
import clsx from 'clsx';
import { Icon, Seg, showToast, Toggle } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { hasDraggedFiles } from '../../drag-drop';
import { useAppStore } from '../../store';
import { naiPreciseReferenceCapability, preciseReferenceBaseType, preciseReferenceSameOutfit, preciseReferenceTypeOf, supportsNAIVibeTransfer, type NAIPreciseReferenceCapability, type PreciseReferenceBaseType } from '../../types';
import { naiReferenceBucket, naiReferencePadSize } from '../../nai-dimensions';
import { ReferencePresetQuickSaveDialog, type QuickPresetSource } from '../ReferenceQuickSave';
import { HeadAction, Section, SliderField } from '../controls';
import { useDraftGroups } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { showStepToast } from '../guarded-undo';
import { LibraryImagePicker } from '../LibraryPicker';
import { fileOrigin, referencePresetOrigin } from '../../asset-library/reference-input';
import { originLabel } from '../../library/input-labels';
import type { InputOrigin } from '../../types';

/**
 * What a reference of this size becomes in the request, as the official client prepares it for the model:
 * "pad" (V4.5) fits it into the nearest of three sizes and pads the rest; "bucket" (V5) covers the nearest ~1 MP
 * bucket and crops around the centre. `lostPercent` is the padded border, or the cropped part, of the target.
 */
export function recommendPreciseSize(w?: number, h?: number, preprocess: NAIPreciseReferenceCapability['preprocess'] = 'pad') {
  if (!w || !h) return null;
  if (preprocess === 'bucket') {
    const bucket = naiReferenceBucket(w, h);
    const lostPercent = Math.round((1 - (bucket.width * bucket.height) / (bucket.resizeWidth * bucket.resizeHeight)) * 100);
    return { preprocess, target: { width: bucket.width, height: bucket.height }, exact: bucket.unchanged, lostPercent };
  }
  const pad = naiReferencePadSize(w, h);
  const lostPercent = Math.round((1 - (pad.fitWidth * pad.fitHeight) / (pad.width * pad.height)) * 100);
  return { preprocess, target: { width: pad.width, height: pad.height }, exact: pad.unchanged, lostPercent };
}

const TYPE_OPTIONS: Array<{ value: PreciseReferenceBaseType; key: 'cv.refs.type.character' | 'cv.refs.type.style' | 'cv.refs.type.both' | 'cv.refs.type.outfit' }> = [
  { value: 'character', key: 'cv.refs.type.character' }, { value: 'style', key: 'cv.refs.type.style' }, { value: 'character&style', key: 'cv.refs.type.both' }, { value: 'costume', key: 'cv.refs.type.outfit' },
];

/**
 * Vibe and Precise references, edited in place (prototype 13; it replaces the old reference dialog): add from a file,
 * tune each one, save one as a reference preset, open the reference presets. The images and values the store keeps
 * are those of the old dialog (same defaults: information 1, strength 1; Precise as character, fidelity 1).
 * What a Precise reference offers follows the model (naiPreciseReferenceCapability): V5 adds the Outfit type and the
 * "same outfit" switch, takes strengths up to 5 and has no fidelity; V4.5 keeps strength 0–1 and fidelity.
 */
export function ReferencesSection() {
  const { t } = useUiText();
  const vibes = useAppStore(state => state.vibeImages);
  const precise = useAppStore(state => state.preciseReferences);
  const model = useAppStore(state => state.params.model);
  const store = useAppStore.getState;
  const vibeOk = supportsNAIVibeTransfer(model), preciseCapability = naiPreciseReferenceCapability(model), preciseOk = preciseCapability !== null;
  // Without the feature the cards keep the V4.5 controls (the values stay editable while the model is changed).
  const strengthMax = preciseCapability?.strengthMax ?? 1, showFidelity = preciseCapability?.fidelity ?? true, outfits = preciseCapability?.outfit ?? false;
  const vibeInput = useRef<HTMLInputElement>(null), preciseInput = useRef<HTMLInputElement>(null);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const presetsButton = useRef<HTMLButtonElement>(null);
  const [quickSave, setQuickSave] = useState<(QuickPresetSource & { target: { kind: 'vibe' | 'precise'; id: string } }) | null>(null);
  const count = vibes.length + precise.length;
  const marked = useDraftGroups().has('refs');
  const toV45 = () => store().setParam('model', model.includes('curated') ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full');

  function readVibe(file: File) {
    const reader = new FileReader();
    reader.onload = event => {
      const dataUrl = event.target?.result as string;
      store().addVibeImage({ id: crypto.randomUUID(), previewUrl: dataUrl, base64: dataUrl.split(',')[1] ?? '', infoExtracted: 1, strength: 1, origin: fileOrigin(file.name) });
    };
    reader.readAsDataURL(file);
  }
  function readPrecise(file: File) {
    const reader = new FileReader();
    reader.onload = event => {
      const dataUrl = event.target?.result as string;
      const probe = new Image();
      probe.onload = () => store().addPreciseReference({ id: crypto.randomUUID(), previewUrl: dataUrl, base64: dataUrl.split(',')[1] ?? '', type: 'character', strength: 1, fidelity: 1, informationExtracted: 1, srcWidth: probe.naturalWidth, srcHeight: probe.naturalHeight, origin: fileOrigin(file.name) });
      probe.onerror = () => showToast({ message: t('cv.refs.readFailed'), tone: 'warn' });
      probe.src = dataUrl;
    };
    reader.onerror = () => showToast({ message: t('cv.refs.readFailed'), tone: 'warn' });
    reader.readAsDataURL(file);
  }
  // 清空 (the old dialog's 全部清除), undone from its toast while there are still no references.
  const clearAll = () => {
    const state = store(), before = { vibeImages: state.vibeImages, preciseReferences: state.preciseReferences };
    state.clearVibeImages(); state.clearPreciseReferences();
    showStepToast(t, t('cv.refs.cleared'), { read: () => ({ vibeImages: store().vibeImages, preciseReferences: store().preciseReferences }), after: { vibeImages: [], preciseReferences: [] }, restore: () => useAppStore.setState(before) });
  };
  const fileInput = (ref: typeof vibeInput, read: (file: File) => void, testId: string, disabled: boolean) => <input ref={ref} type="file" hidden disabled={disabled} accept="image/png,image/jpeg,image/webp" data-testid={testId}
    onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) read(file); }} />;

  const [over, setOver] = useState<'vibe' | 'precise' | null>(null);
  const add = (kind: 'vibe' | 'precise', enabled: boolean, input: typeof vibeInput, read: (file: File) => void) => {
    const accept = (event: DragEvent) => {
      if (!hasDraggedFiles(event.dataTransfer)) return false;
      event.preventDefault(); event.stopPropagation();
      return enabled;
    };
    return <span className={clsx('cv-ref-add', over === kind && 'is-over')} data-image-input-area
      onDragOver={event => { if (accept(event)) setOver(kind); }} onDragLeave={() => setOver(null)}
      onDrop={event => {
        setOver(null);
        if (!accept(event)) return;
        for (const file of event.dataTransfer.files) if (/^image\/(png|jpeg|webp)$/.test(file.type)) read(file);
      }}>
      <button type="button" className="cv-hact" disabled={!enabled} title={enabled ? t('cv.refs.drop') : t(`cv.refs.${kind}No`)} onClick={() => input.current?.click()} data-testid={`cv-add-${kind}`}>
        <Icon name="plus" size={13} />{t(`cv.refs.${kind}`)}
      </button>
      {fileInput(input, read, `cv-${kind}-file`, !enabled)}
    </span>;
  };
  const summary = [vibes.length && `${t('cv.refs.vibe')} ${vibes.length}`, precise.length && `${t('cv.refs.precise')} ${precise.length}`].filter(Boolean).join(' · ');
  return <Section testId="cv-references" summary={summary} className="cv-refs" title={t('cv.refs')} changed={marked} badge={<>{count > 0 && <span className="cv-sh-n ui-faint">{t('cv.refs.count', { n: count })}</span>}{marked ? <DraftBadge /> : null}</>}
    actions={<>
      {count > 0 && <HeadAction icon="trash" onClick={clearAll} title={t('cv.refs.clearTip')} testId="cv-ref-clear">{t('cv.refs.clear')}</HeadAction>}
      {/* Each button with its own file input in one area: click one, then paste (image-paste.tsx picks that input). */}
      {add('vibe', vibeOk, vibeInput, readVibe)}
      {add('precise', preciseOk, preciseInput, readPrecise)}
      <HeadAction buttonRef={presetsButton} icon="library" pressed={presetsOpen} onClick={() => setPresetsOpen(open => !open)} testId="cv-ref-presets">{t('cv.fromLib')}</HeadAction>
    </>}>
    {vibes.map(image => <div key={image.id} className="cv-ref" data-testid="cv-vibe">
      <img src={image.previewUrl} alt={t('cv.refs.thumb')} />
      <div className="cv-ref-body">
        <div className="cv-ref-title"><span className="ui-tag ui-tag--accent">{t('cv.refs.vibe')}</span>{!vibeOk && <span className="cv-ref-warn">{t('cv.refs.vibeNo')}</span>}</div>
        <OriginLine origin={image.origin} />
        <SliderField label={t('cv.refs.info')} value={image.infoExtracted} min={0} max={1} step={0.01} onChange={value => store().updateVibeImage(image.id, { infoExtracted: value })} />
        <SliderField label={t('cv.refs.strength')} value={image.strength} min={0} max={1} step={0.01} onChange={value => store().updateVibeImage(image.id, { strength: value })} />
      </div>
      <div className="cv-ref-acts">
        <button type="button" className="cv-iconbtn" aria-label={t('cv.refs.save')} title={t('cv.refs.save')} onClick={() => setQuickSave({ target: { kind: 'vibe', id: image.id }, previewUrl: image.previewUrl, base64: image.base64, name: originName(image.origin), params: { kind: 'vibe', preciseType: 'character', strength: image.strength, fidelity: 1, infoExtracted: image.infoExtracted } })}><Icon name="star" size={14} /></button>
        <button type="button" className="cv-iconbtn" aria-label={t('cv.refs.remove')} title={t('cv.refs.remove')} onClick={() => store().removeVibeImage(image.id)}><Icon name="x" size={14} /></button>
      </div>
    </div>)}
    {precise.map(image => {
      const fit = recommendPreciseSize(image.srcWidth, image.srcHeight, preciseCapability?.preprocess);
      const base = preciseReferenceBaseType(image.type), sameOutfit = preciseReferenceSameOutfit(image.type);
      // An Outfit reference on a model without them is skipped by the request (as the official client does).
      const skipped = preciseOk && !outfits && base === 'costume';
      const size = `${image.srcWidth}×${image.srcHeight}`;
      return <div key={image.id} className="cv-ref" data-testid="cv-precise">
        <img src={image.previewUrl} alt={t('cv.refs.thumb')} />
        <div className="cv-ref-body">
          <div className="cv-ref-title"><span className="ui-tag ui-tag--accent">{t('cv.refs.precise')}</span>{!preciseOk && <span className="cv-ref-warn">{t('cv.refs.preciseNo')}</span>}{skipped && <span className="cv-ref-warn" data-testid="cv-precise-skipped">{t('cv.refs.outfitNo')}</span>}</div>
          <OriginLine origin={image.origin} />
          <Seg<PreciseReferenceBaseType> full size="sm" label={t('cv.refs.type')} value={base} onChange={next => { if (next !== base) store().updatePreciseReference(image.id, { type: preciseReferenceTypeOf(next) }); }}
            options={TYPE_OPTIONS.filter(option => outfits || option.value !== 'costume' || base === 'costume').map(option => ({ value: option.value, label: t(option.key) }))} />
          {outfits && sameOutfit !== null && <label className="cv-inline-toggle cv-inline-toggle--row" title={t('cv.refs.sameOutfitTip')}><span>{t('cv.refs.sameOutfit')}</span>
            <Toggle checked={sameOutfit} label={t('cv.refs.sameOutfit')} onChange={value => store().updatePreciseReference(image.id, { type: preciseReferenceTypeOf(base, value) })} /></label>}
          <SliderField label={t('cv.refs.strength')} value={image.strength} min={0} max={strengthMax} step={strengthMax > 1 ? 0.05 : 0.01} onChange={value => store().updatePreciseReference(image.id, { strength: value })} />
          {showFidelity && <SliderField label={t('cv.refs.fidelity')} value={image.fidelity} min={0} max={1} step={0.01} onChange={value => store().updatePreciseReference(image.id, { fidelity: value })} />}
          {fit && <small className={clsx('cv-ref-size', fit.exact && 'is-ok')}>{fit.exact
            ? t('cv.refs.fits', { source: size })
            : t(fit.preprocess === 'bucket' ? 'cv.refs.cropped' : 'cv.refs.padded', { source: size, target: `${fit.target.width}×${fit.target.height}`, pad: String(fit.lostPercent) })}</small>}
        </div>
        <div className="cv-ref-acts">
          <button type="button" className="cv-iconbtn" aria-label={t('cv.refs.save')} title={t('cv.refs.save')} onClick={() => setQuickSave({ target: { kind: 'precise', id: image.id }, previewUrl: image.previewUrl, base64: image.base64, name: originName(image.origin), params: { kind: 'precise', preciseType: image.type, strength: image.strength, fidelity: image.fidelity, infoExtracted: 1 } })}><Icon name="star" size={14} /></button>
          <button type="button" className="cv-iconbtn" aria-label={t('cv.refs.remove')} title={t('cv.refs.remove')} onClick={() => store().removePreciseReference(image.id)}><Icon name="x" size={14} /></button>
        </div>
      </div>;
    })}
    {!preciseOk && <div className="cv-ref-hint ui-faint"><span>{t('cv.refs.preciseNo')}</span><button type="button" className="cv-link" onClick={toV45}>{t('cv.refs.toV45')}</button></div>}
    <LibraryImagePicker purpose="reference" open={presetsOpen} anchor={presetsButton} onClose={() => setPresetsOpen(false)} />
    {quickSave && <ReferencePresetQuickSaveDialog source={quickSave} onClose={() => setQuickSave(null)} onSaved={item => {
      // The saved 参考图 becomes the reference's origin (the next image names it).
      const origin = referencePresetOrigin(item), target = quickSave.target;
      if (target.kind === 'vibe') store().updateVibeImage(target.id, { origin }); else store().updatePreciseReference(target.id, { origin });
    }} />}
  </Section>;
}

const originName = (origin?: InputOrigin) => origin && (origin.kind === 'file' || origin.kind === 'reference_preset' || origin.kind === 'history') ? (origin.name ?? '').replace(/\.[a-z0-9]+$/i, '') : '';
/** Where a reference came from (a 参考图 with its group, a history image, a file), as the image's details will say. */
function OriginLine({ origin }: { origin?: InputOrigin }) {
  const { t } = useUiText();
  if (!origin || origin.kind === 'canvas') return null;
  return <span className="cv-ref-origin" title={originLabel(t, origin)} data-testid="cv-ref-origin">{originLabel(t, origin)}</span>;
}

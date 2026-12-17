import { useState, type RefObject } from 'react';
import { ConfirmDialog, Seg, Toggle, showToast } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { useAppStore } from '../../store';
import { baseModelForInpaint, NAI_INPAINT_MODELS, type NAIInpaintModel } from '../../types';
import { HeadAction, Section, Select, SliderField } from '../controls';
import { useDraftGroups } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { EffortToggle, modelOption, PromptSection, StyleSection } from './prompt';
import { ParamsSection } from './params';
import { SourceCard } from './source';

/** Why a click on 重绘 would be refused before any request (the store's own checks, shown before the click). */
export function useInpaintBlock(): string {
  const { t } = useUiText();
  const recipe = useAppStore(state => state.inpaintRecipe);
  const inpaintModel = useAppStore(state => state.inpaintModel);
  const refs = useAppStore(state => state.vibeImages.length + state.preciseReferences.length);
  const furry = useAppStore(state => state.settings?.modelMode === 'furry');
  const source = useAppStore(state => state.workbenchImage);
  const mask = useAppStore(state => state.inpaintMask);
  if (recipe && (refs > 0 || furry)) return t('cv.ip.noRefs');
  if (recipe && recipe.model !== baseModelForInpaint(inpaintModel)) return t('cv.ip.modelMismatch');
  if (!source) return t('cv.gen.noImage');
  if (!mask) return t('cv.ip.needMask');
  return '';
}

/**
 * Inpaint's left column (prototype 16): the source and where the next image starts from, the inpaint model (with
 * NovelAI's defaults), the strength, and the separate inpaint settings switch (the old "independent inpaint recipe":
 * off keeps only the positive prompt separate and shares the rest with Txt2Img). The brush, its size, colour and
 * opacity are on the stage's mask tool bar. The prompt, Style and settings sections edit the recipe in use.
 */
export function InpaintSettings({ paramsRef }: { paramsRef?: RefObject<HTMLElement | null> } = {}) {
  const { t, language } = useUiText();
  const sourceMode = useAppStore(state => state.inpaintSourceMode);
  const setSourceMode = useAppStore(state => state.setInpaintSourceMode);
  const model = useAppStore(state => state.inpaintModel);
  const setModel = useAppStore(state => state.setInpaintModel);
  const strength = useAppStore(state => state.inpaintStrength);
  const setStrength = useAppStore(state => state.setInpaintStrength);
  const recipe = useAppStore(state => state.inpaintRecipe);
  const setRecipe = useAppStore(state => state.setInpaintRecipe);
  const positive = useAppStore(state => state.inpaintPositivePrompt);
  const setPositive = useAppStore(state => state.setInpaintPositivePrompt);
  const groups = useDraftGroups();
  const [dropOpen, setDropOpen] = useState(false);
  const block = useInpaintBlock();
  const options = NAI_INPAINT_MODELS.map(item => modelOption(language, item));
  // The old 恢复官网默认, unchanged.
  const restoreDefaults = () => {
    const state = useAppStore.getState();
    state.setInpaintModel('nai-diffusion-5-full-inpainting');
    state.setInpaintStrength(1);
    state.setBrushSize(4);
    state.setBrushOpacity(0.55);
    state.setBrushColor('#ffffff');
    state.setBrushMode('paint');
    state.setBrushShape('round');
    showToast({ message: t('cv.ip.defaultsDone') });
  };
  const hint = strength < 0.6 ? 'cv.ip.strengthLow' : strength > 0.9 ? 'cv.ip.strengthFull' : 'cv.ip.strengthHigh';
  const scope = recipe ? 'inpaint' : 'base';
  const settingsMarked = groups.has('inpaint');
  const sourceMarked = groups.has('source') || groups.has('mask');
  return <>
    <Section testId="cv-ip-model" variant="strip" className="cv-model" changed={settingsMarked} badge={settingsMarked ? <DraftBadge /> : undefined}
      headerControl={<>
        <Select<NAIInpaintModel> label={t('cv.ip.model')} value={model} options={options} onChange={setModel} testId="cv-ip-model-select" />
        <EffortToggle executionModel={model} scope={scope} />
      </>}
      actions={<HeadAction icon="restore" title={t('cv.ip.defaultsTip')} onClick={restoreDefaults}>{t('cv.ip.defaults')}</HeadAction>} />
    <Section testId="cv-ip-source" variant="strip" className="cv-source-section" changed={sourceMarked} badge={sourceMarked ? <DraftBadge /> : undefined}>
      <SourceCard mode="inpaint" next={<Seg<'original' | 'latest'> size="sm" label={t('cv.src.next')} value={sourceMode} onChange={value => void setSourceMode(value)} options={[
        { value: 'original', label: t('cv.src.original') }, { value: 'latest', label: t('cv.src.latest') },
      ]} />} />
      <SliderField inline label={t('cv.ip.strength')} title={t(hint)} value={strength} min={0.1} max={1} step={0.01} normalize={value => Math.min(1, Math.max(0.1, value))} onChange={setStrength} testId="cv-ip-strength" />
    </Section>
    <Section testId="cv-ip-separate" variant="strip" className="cv-scope">
      <label className="cv-row" title={t(recipe ? 'cv.ip.separateOn' : 'cv.ip.separateOff')}>
        <span>{t('cv.ip.separate')}</span>
        <small className="ui-faint cv-grow">{t(recipe ? 'cv.ip.scopeOnly' : 'cv.ip.scopeShared')}</small>
        <Toggle checked={!!recipe} label={t('cv.ip.separate')} onChange={on => { if (on) setRecipe({}); else setDropOpen(true); }} />
      </label>
      {block === t('cv.ip.noRefs') && <p className="cv-note cv-note--warn">{block}</p>}
    </Section>
    <PromptSection key={scope} scope={scope} positive={recipe ? undefined : { value: positive, onChange: setPositive }} draftGroup={recipe ? 'inpaintPrompt' : ['inpaintPrompt', 'prompt']} effortModel={model} />
    <StyleSection key={`style-${scope}`} scope={scope} />
    <ParamsSection key={`params-${scope}`} ref={paramsRef} scope={scope} lockSizeToSource effortModel={model} />
    <ConfirmDialog open={dropOpen} title={t('cv.ip.separateDrop')} description={t('cv.ip.separateDropBody')} confirmLabel={t('cv.ip.separateDropOk')} cancelLabel={t('c.cancel')}
      onConfirm={() => { setRecipe(null); setDropOpen(false); }} onCancel={() => setDropOpen(false)} />
  </>;
}

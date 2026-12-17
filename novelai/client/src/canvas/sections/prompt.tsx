import { useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Button, Checkbox, Dialog, Icon, Seg, showToast } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { useAppStore } from '../../store';
import { relatedTags } from '../../related-tags';
import { localizedTagLabel } from '../../prompt-data';
import { splitPromptTags, parseWeightedTag, formatMultiplier, setTagLevelInPrompt } from '../../prompt-weight';
import { normalizePrompt, DEFAULT_NORMALIZE_OPTIONS, NORMALIZE_LABELS, type NormalizeOptions } from '../../prompt-normalize';
import { DEFAULT_MODEL_FOR_MODE, NAI_MODELS, supportsNAIModelMode, type GenerateParams, type ModelMode, type PromptTemplate } from '../../types';
import { naiEffortOf, supportsNAIEffort, type NAIEffort } from '../../nai-effort';
import { PromptTextarea } from '../PromptTextarea';
import { HeadAction, Section, Select, optionLabel } from '../controls';
import { StylePresetPicker } from './style-presets';
import { setPromptField, useRecipe, type PositiveOverride, type RecipeScope } from '../scope';
import { useDraftGroups, useDraftValue } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { PromptLibraryPicker } from '../LibraryPicker';

/** Writes a setting and reloads the settings (as the old panel did for the model family, locks and completion). */
async function writeSetting(key: string, value: unknown) {
  await window.naiDesktop.setSetting(key as never, value as never);
  await useAppStore.getState().refreshSettings();
}

/** Keep the full localized name and hint in the menu, not in the writing rail. */
export function modelOption<T extends string>(language: string, item: { value: T; label: string }) {
  const { name, hint } = optionLabel(language, item.value, item.label);
  const triggerLabel = name.replace(/^NAI Diffusion /, '').replace(/ Inpaint$/, '').replace(/^([0-9])/, 'V$1');
  return { value: item.value, label: name, hint, triggerLabel };
}

/** Model: the family switch (anime / Furry, which on V4 and later adds fur dataset) and the model of that family. */
export function ModelSection() {
  const { t, language } = useUiText();
  const model = useAppStore(state => state.params.model);
  const modelMode: ModelMode = useAppStore(state => state.settings?.modelMode ?? 'anime');
  const setParam = useAppStore(state => state.setParam);
  const options = NAI_MODELS.filter(item => supportsNAIModelMode(item.value, modelMode)).map(item => modelOption(language, item));
  // The old panel's switchModelMode, unchanged: a modern model stays when it serves the new family.
  async function switchFamily(mode: ModelMode) {
    if (mode === modelMode) return;
    await writeSetting('modelMode', mode);
    if (!supportsNAIModelMode(useAppStore.getState().params.model, mode)) setParam('model', DEFAULT_MODEL_FOR_MODE[mode]);
    showToast({ message: t(mode === 'furry' ? 'cv.family.furryDone' : 'cv.family.animeDone') });
  }
  const marked = useDraftGroups().has('model');
  return <Section className="cv-model" testId="cv-model" changed={marked} badge={marked ? <DraftBadge /> : undefined} headerControl={<>
    <Select<GenerateParams['model']> label={t('cv.model')} value={model} options={options} onChange={value => setParam('model', value)} testId="cv-model-select" />
    <Seg<ModelMode> size="sm" label={t('cv.family')} value={modelMode} onChange={value => void switchFamily(value)} options={[
      { value: 'anime', label: t('cv.family.anime') }, { value: 'furry', label: t('cv.family.furry') },
    ]} />
    <EffortToggle executionModel={model} />
  </>} />;
}

/**
 * V5 Full's Effort toggle (official 2026-10-08, src/nai-effort.ts): High is the full model, Medium the distilled one
 * with fixed steps, sampler and UC. Shown only for an execution model that has it (V5 Full, V5 Full inpainting);
 * scope picks the recipe it sets (the separate inpaint recipe, or the shared base parameters).
 */
export function EffortToggle({ executionModel, scope = 'base' }: { executionModel: string; scope?: RecipeScope }) {
  const { t } = useUiText();
  const { params, setParam } = useRecipe(scope);
  if (!supportsNAIEffort(executionModel)) return null;
  const effort = naiEffortOf(params, executionModel);
  const high = t('cv.effort.high'), medium = t('cv.effort.medium');
  return <div data-testid="cv-effort">
    <Seg<NAIEffort> size="sm" label={t('cv.effort')} value={effort} onChange={value => setParam('effort', value)} options={[
      { value: 'high', label: 'High', ariaLabel: high, title: `${high} · ${t('cv.effort.hint')}` },
      { value: 'medium', label: <span>Med<span className="cv-effort-tail">ium</span></span>, ariaLabel: medium, title: `${medium} · ${t('cv.effort.tip')}` },
    ]} />
  </div>;
}

/** The lock of the Style or the negative prompt (the old toggleLock): saving the text keeps it over resets and templates. */
function FieldLock({ which }: { which: 'style' | 'neg' }) {
  const { t } = useUiText();
  const locked = useAppStore(state => (which === 'style' ? state.settings?.lockStylePrompt : state.settings?.lockNegativePrompt) ?? false);
  async function toggle() {
    const state = useAppStore.getState();
    const next = !locked;
    if (next) await window.naiDesktop.setSetting(which === 'style' ? 'savedStylePrompt' : 'savedNegativePrompt', which === 'style' ? state.params.stylePrompt : state.params.negativePrompt);
    await writeSetting(which === 'style' ? 'lockStylePrompt' : 'lockNegativePrompt', next);
    showToast({ message: t(next ? 'cv.lockedDone' : 'cv.unlockedDone') });
  }
  return <button type="button" className={clsx('cv-iconbtn', locked && 'is-on')} aria-pressed={locked} aria-label={t(locked ? 'cv.unlock' : 'cv.lock')} title={t('cv.lockTip')} onClick={() => void toggle()}><Icon name={locked ? 'lock' : 'unlock'} size={14} /></button>;
}

/** Reads a prompt field of a scope now (the library picker's undo checks it; legacy: the inpaint positive prompt). */
function fieldReader(scope: RecipeScope, field: 'positive' | 'negative', legacy = false) {
  return () => {
    const state = useAppStore.getState();
    const recipe = scope === 'inpaint' && state.inpaintRecipe ? state.inpaintRecipe : state.params;
    if (field === 'positive') return legacy ? state.inpaintPositivePrompt : recipe.positivePrompt;
    return recipe.negativePrompt;
  };
}

/** Each paragraph owns its tools, picker and selection, even while editing the other direction. */
export function PromptSection({ scope = 'base', positive, negative = false, effortModel }: { scope?: RecipeScope; positive?: PositiveOverride; negative?: boolean; effortModel?: string }) {
  const { t, language } = useUiText();
  const { params } = useRecipe(scope);
  const isPositive = !negative;
  const key = negative ? 'negativePrompt' : 'positivePrompt';
  const value = positive?.value ?? params[key];
  const setValue = positive?.onChange ?? ((next: string) => setPromptField(scope, key, next));
  const marked = useDraftValue(positive ? 'inpaintPositivePrompt' : `${scope === 'base' ? 'params' : 'inpaintRecipe'}.${key}`) !== undefined;
  const medium = naiEffortOf(params, effortModel ?? params.model) === 'medium';
  const autoComplete = useAppStore(state => state.settings?.autoComplete ?? true);
  const title = t(negative ? 'cv.tab.neg' : 'cv.tab.pos');
  const id = negative ? 'cv-negative' : 'cv-prompt';
  const [weightsOpen, setWeightsOpen] = useState(false);
  const [tidyOpen, setTidyOpen] = useState(false);
  const [relatedOpen, setRelatedOpen] = useState(false);
  const libraryButton = useRef<HTMLButtonElement>(null), presetsButton = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<'' | 'presets' | 'library'>('');
  // Keep dialogs launched by the picker mounted after its popover closes.
  const lastPicker = useRef(picker);
  if (picker) lastPicker.current = picker;
  const weightTags = useMemo(() => splitPromptTags(value).map(segment => parseWeightedTag(segment)), [value]);
  const related = useMemo(() => relatedTags(value, 8), [value]);
  const tagCount = useMemo(() => value.trim().split(',').filter(part => part.trim().length > 0).length, [value]);
  const charCount = useMemo(() => Array.from(value).length, [value]);

  async function toggleAutoComplete() {
    const next = !autoComplete;
    await writeSetting('autoComplete', next);
    showToast({ message: t(next ? 'cv.ac.onDone' : 'cv.ac.offDone') });
  }
  // The old applyTemplate, unchanged: prefix, current prompt, suffix joined by ", "; the template's negative prompt
  // replaces the negative one unless the base one is locked (the separate inpaint recipe has no lock).
  function applyTemplate(template: PromptTemplate) {
    const state = useAppStore.getState();
    const parts = [template.prefix.trim(), value.trim(), template.suffix.trim()].filter(Boolean);
    setValue(parts.join(', '));
    if (template.negativePrompt.trim() && (scope === 'inpaint' || !(state.settings?.lockNegativePrompt ?? false))) {
      if (scope === 'inpaint') state.setInpaintRecipeParam('negativePrompt', template.negativePrompt.trim());
      else state.setParam('negativePrompt', template.negativePrompt.trim());
    }
    showToast({ message: t('cv.templateDone', { name: template.name }) });
  }
  function appendChip(tag: string) {
    const current = value.trim();
    setValue(current ? `${current.replace(/\s*,?\s*$/, '')}, ${tag}, ` : `${tag}, `);
  }

  return <Section testId={negative ? 'cv-neg' : 'cv-prompt'} title={title} className="cv-manuscript" changed={marked} badge={marked ? <DraftBadge /> : undefined}
    headerControl={<span className="cv-count ui-faint" title={t('cv.wildcard')}>{t('cv.counts', { n: tagCount, c: charCount })}</span>}
    actions={<>
      {negative && scope === 'base' && <FieldLock which="neg" />}
      <HeadAction buttonRef={presetsButton} icon="preset" pressed={picker === 'presets'} title={t('cv.presetsTip')} onClick={() => setPicker(open => open === 'presets' ? '' : 'presets')} testId={`${id}-presets`}>{t('cv.presets')}</HeadAction>
      <HeadAction buttonRef={libraryButton} icon="library" pressed={picker === 'library'} title={t('cv.fromLibTip')} onClick={() => setPicker(open => open === 'library' ? '' : 'library')} testId={`${id}-library`}>{t('cv.fromLib')}</HeadAction>
    </>}>
    <PromptTextarea value={value} onChange={setValue} model={params.model} enabled={autoComplete} rows={negative ? 1 : 3} testId={negative ? 'cv-negative' : 'cv-positive'}
      ariaLabel={title} placeholder={t(negative ? 'cv.negPlaceholder' : 'cv.posPlaceholder')} />
    <div className="cv-pfoot">
      <HeadAction icon="wand" onClick={() => setTidyOpen(true)} disabled={!value.trim()}>{t('cv.tidy')}</HeadAction>
      <HeadAction icon="filter" pressed={weightsOpen} title={t('cv.weightsTip')} onClick={() => setWeightsOpen(!weightsOpen)} disabled={!weightTags.length}>{t('cv.weights')}</HeadAction>
      {related.length > 0 && <HeadAction icon="tag" pressed={relatedOpen} onClick={() => setRelatedOpen(!relatedOpen)}>{t('cv.related')}</HeadAction>}
      <HeadAction pressed={autoComplete} title={t('cv.ac.tip')} onClick={() => void toggleAutoComplete()}>{t(autoComplete ? 'cv.ac.on' : 'cv.ac.off')}</HeadAction>
    </div>
    {medium && !isPositive && <p className="cv-note cv-note--warn" data-testid="cv-effort-neg">{t('cv.effort.negIgnored')}</p>}
    {weightsOpen && weightTags.length > 0 && <div className="cv-weights" data-testid="cv-weights">
      {weightTags.map((tag, index) => <div key={`${tag.core}-${index}`} className={clsx('cv-weight', tag.level > 0 && 'is-up', tag.level < 0 && 'is-down')}>
        <button type="button" aria-label={t('cv.weightDown', { tag: tag.core })} onClick={() => setValue(setTagLevelInPrompt(value, index, tag.level - 1))}><Icon name="minus" size={12} /></button>
        <span title={tag.raw}>{tag.core || t('cv.emptyTag')}{tag.level !== 0 && <em>{formatMultiplier(tag.level)}</em>}</span>
        <button type="button" aria-label={t('cv.weightUp', { tag: tag.core })} onClick={() => setValue(setTagLevelInPrompt(value, index, tag.level + 1))}><Icon name="plus" size={12} /></button>
      </div>)}
    </div>}
    {relatedOpen && related.length > 0 && <div className="cv-chips">{related.map(item => <button key={item.tag} type="button" className="cv-chip" aria-label={t('cv.relatedAdd', { tag: item.tag })} title={`${item.tag}: ${localizedTagLabel(item.tag, item.zh, language)}`} onClick={() => appendChip(item.tag)}>
        <span>{item.tag}</span><small>{localizedTagLabel(item.tag, item.zh, language)}</small>
      </button>)}</div>}
    <PromptLibraryPicker key={lastPicker.current} open={!!picker} anchor={picker === 'presets' ? presetsButton : libraryButton} onClose={() => setPicker('')} initialTab={picker === 'presets' ? 'presets' : 'tags'}
      field={isPositive ? 'positive' : 'negative'} scope={scope} comboScope={scope === 'inpaint' ? 'inpaint' : effortModel ? 'legacyInpaint' : 'base'}
      value={value} read={fieldReader(scope, isPositive ? 'positive' : 'negative', !!positive)} onChange={setValue} onTemplate={isPositive ? applyTemplate : undefined} />
    <TidyDialog open={tidyOpen} value={value} onClose={() => setTidyOpen(false)} onApply={next => { setValue(next); setTidyOpen(false); showToast({ message: t('cv.tidy.done') }); }} />
  </Section>;
}

/** The old PromptNormalizeModal: the same options and normalizePrompt, with a preview of the result. */
function TidyDialog({ open, value, onClose, onApply }: { open: boolean; value: string; onClose(): void; onApply(next: string): void }) {
  const { t } = useUiText();
  const [options, setOptions] = useState<NormalizeOptions>(DEFAULT_NORMALIZE_OPTIONS);
  const preview = useMemo(() => normalizePrompt(value, options), [value, options]);
  return <Dialog open={open} onClose={onClose} title={t('cv.tidy.title')} width={560} footer={<>
    <Button onClick={onClose}>{t('c.cancel')}</Button>
    <Button variant="primary" disabled={!preview.trim()} onClick={() => onApply(preview)}>{t('cv.tidy.apply')}</Button>
  </>}>
    <div className="cv-tidy">
      <div className="cv-tidy-opts">{NORMALIZE_LABELS.map(({ key }) => <label key={key} className="cv-check"><Checkbox checked={options[key]} label={t(`cv.tidy.${key}` as never)} onChange={next => setOptions(current => ({ ...current, [key]: next }))} /><span>{t(`cv.tidy.${key}` as never)}</span></label>)}</div>
      <div className="cv-tidy-prev"><small className="ui-faint">{t('cv.tidy.preview')}</small><div className="cv-tidy-box ui-mono">{preview || t('cv.tidy.empty')}</div></div>
    </div>
  </Dialog>;
}

export function StyleSection({ scope = 'base' }: { scope?: RecipeScope } = {}) {
  const { t } = useUiText();
  const { params } = useRecipe(scope);
  const autoComplete = useAppStore(state => state.settings?.autoComplete ?? true);
  const marked = useDraftGroups().has(scope === 'inpaint' ? 'inpaintStyle' : 'style');
  const presetsButton = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  return <Section testId="cv-style" title={t('cv.style')} changed={marked} badge={marked ? <DraftBadge /> : undefined} actions={<>
    {scope === 'base' && <FieldLock which="style" />}
    <HeadAction buttonRef={presetsButton} icon="preset" pressed={pickerOpen} onClick={() => setPickerOpen(!pickerOpen)} testId="cv-style-presets">{t('cv.presets')}</HeadAction>
  </>}>
    <PromptTextarea value={params.stylePrompt} model={params.model} enabled={autoComplete} rows={1} ariaLabel={t('cv.style')} placeholder={t('cv.stylePlaceholder')} testId="cv-style-input" onChange={next => setPromptField(scope, 'stylePrompt', next)} />
    <StylePresetPicker scope={scope} open={pickerOpen} anchor={presetsButton} onClose={() => setPickerOpen(false)} />
  </Section>;
}

import { useLayoutEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Button, Disclosure, Icon, MenuButton, Seg, Tabs, Toggle, showToast, tabIds, type MenuEntry } from '../../ui';
import { useUiText } from '../../ui/i18n';
import { useAppStore } from '../../store';
import {
  DEFAULT_PARAMS, MAX_NAI_SEED, NAI_MODELS, NAI_INPAINT_MODELS, NAI_SAMPLERS, NAI_UC_PRESETS, isNAIV4PlusModel, isNAIV5Model, supportsNAINoiseScheduleControl, supportsNAIVariety,
  type GenerateParams, type QualityPreset,
} from '../../types';
import { maxNAIDimensionFor, NAI_DIMENSION_STEP, NAI_MIN_DIMENSION, snapNAIDimensionWithinArea } from '../../nai-dimensions';
import { NAI_MEDIUM_FIXED, naiEffortOf, supportsNAIEffort } from '../../nai-effort';
import { Labeled, NumberField, Section, Select, SliderField, optionLabel } from '../controls';
import { useCanvasSize, useRecipe, type RecipeScope } from '../scope';
import { useDraftGroups, useDraftValue } from '../draft-model';
import { DraftBadge } from '../DraftBadge';
import { showStepToast, type GuardedStep } from '../guarded-undo';
import { pickRecipe, recipeStep, writeRecipeFields, type RecipeFields } from '../style-preset-apply';
import { InpaintModel } from './inpaint';
import { ModelSection, modelOption } from './prompt';
import { OutputSection } from './output';

/** The views of the desk: its tabs (画幅 / 采样 / 模型与输出 / 全部). */
export type DeskView = 'size' | 'sampling' | 'model' | 'all';
/** What a strip button opens: a view, or the seed (in the sampling view, scrolled to and focused). */
export type DeskTarget = DeskView | 'seed';
export const deskViewOf = (target: DeskTarget): DeskView => target === 'seed' ? 'sampling' : target;
/** A strip button pressed: the button that opened the desk closes it; any other opens the desk at its own place. */
export function pressStrip(open: boolean, current: DeskTarget, pressed: DeskTarget): { open: boolean; target: DeskTarget } {
  return open && current === pressed ? { open: false, target: current } : { open: true, target: pressed };
}
const DESK_ID = 'cv-param-desk';

/**
 * The footer of the manuscript: four compact buttons (model and effort, size, sampling, seed with its one-click
 * fix/free switch). Each opens the desk between the manuscript and the strip at its own view; the desk pushes the
 * manuscript up (it keeps at least ~200px to write in, canvas.css) and never moves the writing scroll by itself.
 */
export function ParamStrip({ mode, open, setOpen }: { mode: 't2i' | 'i2i' | 'inpaint'; open: boolean; setOpen(value: boolean): void }) {
  const { t, language } = useUiText();
  const inpaint = mode === 'inpaint';
  const separate = useAppStore(state => inpaint && !!state.inpaintRecipe);
  const params = useAppStore(state => inpaint && state.inpaintRecipe ? state.inpaintRecipe : state.params);
  const model = useAppStore(state => inpaint ? state.inpaintModel : state.params.model);
  const family = useAppStore(state => state.settings?.modelMode ?? 'anime');
  const { size } = useCanvasSize(mode, params);
  const name = modelOption(language, (inpaint ? NAI_INPAINT_MODELS : NAI_MODELS).find(item => item.value === model)!).triggerLabel;
  const effort = supportsNAIEffort(model) ? naiEffortOf(params, model) : null;
  const steps = effort === 'medium' ? NAI_MEDIUM_FIXED.steps : params.steps;
  const fixed = params.seedMode === 'fixed';
  const groups = useDraftGroups();
  const recipeMarked = separate && groups.has('inpaintParams');
  const draft = {
    model: (inpaint && groups.has('inpaint')) || (!separate && (groups.has('model') || groups.has('output'))),
    size: recipeMarked || (!separate && groups.has('size')),
    sampling: recipeMarked || (!separate && groups.has('params')),
    seed: recipeMarked || (!separate && groups.has('seed')),
  };
  const marked = draft.model || draft.size || draft.sampling || draft.seed;
  const [target, setTarget] = useState<DeskTarget>('all');
  const view = deskViewOf(target);
  const triggers = useRef<Partial<Record<DeskTarget, HTMLButtonElement | null>>>({});
  const desk = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); (triggers.current[target] ?? triggers.current.model)?.focus({ preventScroll: true }); };
  const press = (pressed: DeskTarget) => { const next = pressStrip(open, target, pressed); setTarget(next.target); if (next.open) setOpen(true); else close(); };
  // Opening or switching the view starts at its top with the tab focused; the seed is scrolled to and focused.
  useLayoutEffect(() => {
    const scroller = body.current;
    if (!open || !scroller) return;
    const seed = target === 'seed' ? scroller.querySelector<HTMLElement>('[data-testid="cv-seed"]') : null;
    if (seed) {
      scroller.scrollTop += seed.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
      (seed.querySelector<HTMLElement>('input:not(:disabled)') ?? seed.querySelector<HTMLElement>('[role="radio"][tabindex="0"]'))?.focus({ preventScroll: true });
    } else {
      scroller.scrollTop = 0;
      desk.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    }
  }, [open, target]);
  const chip = (key: Exclude<DeskTarget, 'all'>, part: string, value: string) => ({
    ref: (node: HTMLButtonElement | null) => { triggers.current[key] = node; },
    type: 'button' as const, 'data-testid': `cv-strip-${key}`, 'aria-expanded': open && target === key, 'aria-controls': open ? DESK_ID : undefined,
    title: t('cv.params.chip', { part, value }), 'aria-label': t('cv.params.chip', { part, value }), onClick: () => press(key),
    className: clsx('cv-pchip', `cv-pchip--${key}`, draft[key] && 'is-draft'),
  });
  const modelText = `${name}${inpaint ? '' : ` · ${t(`cv.family.${family}`)}`}${effort ? ` · ${effort === 'medium' ? 'Medium' : 'High'}` : ''}`;
  const sizeText = size ? `${size.width}×${size.height}` : t('cv.src');
  const samplingText = `${t('cv.params.steps', { steps })} · CFG ${params.cfgScale}`;
  const seedText = fixed ? `#${params.seed}` : `Seed ${t('cv.seed.random')}`;
  const ids = tabIds('cv-desk', view);
  return <>
    {open && <div ref={desk} id={DESK_ID} className="cv-param-desk" role="region" aria-label={t('cv.params')} data-testid="cv-param-desk" data-view={view} onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault(); event.stopPropagation(); close();
    }}>
      <header>
        <Tabs<DeskView> label={t('cv.params.views')} value={view} onChange={setTarget} idBase="cv-desk" className="cv-desk-tabs" tabs={[
          { value: 'size', label: t('cv.params.view.size') }, { value: 'sampling', label: t('cv.params.view.sampling') },
          { value: 'model', label: t(inpaint ? 'cv.params.view.modelOnly' : 'cv.params.view.model') }, { value: 'all', label: t('cv.params.view.all') },
        ]} />
        <button type="button" className="cv-iconbtn" data-testid="cv-param-close" aria-label={t('c.close')} title={t('c.close')} onClick={close}><Icon name="x" size={16} /></button>
      </header>
      <div ref={body} className="cv-param-scroll" role="tabpanel" id={ids.panel} aria-labelledby={ids.tab}><DeskBody mode={mode} view={view} /></div>
    </div>}
    <div className="cv-param-strip" role="group" aria-label={t('cv.params')} data-testid="cv-param-strip">
      {marked && <i className="ui-kado" aria-label={t('cv.draft.badge')} />}
      <button {...chip('model', t('cv.params.view.modelOnly'), modelText)}>
        <span className="cv-pchip-name">{name}</span>{!inpaint && <span className="cv-pchip-fam"> · {t(`cv.family.${family}`)}</span>}{effort && <span className="cv-pchip-effort"> · {effort === 'medium' ? 'Medium' : 'High'}</span>}
      </button>
      <button {...chip('size', t('cv.size'), sizeText)}>{sizeText}</button>
      <button {...chip('sampling', t('cv.params.view.sampling'), samplingText)}>{t('cv.params.steps', { steps })} · <span className="cv-pchip-unit">CFG </span>{params.cfgScale}</button>
      <span className="cv-pseed">
        <button {...chip('seed', t('cv.seed'), seedText)}>{fixed ? seedText : <><span className="cv-pchip-unit">Seed </span>{t('cv.seed.random')}</>}</button>
        <button type="button" className={clsx('cv-iconbtn', fixed && 'is-on')} data-testid="cv-strip-seed-mode" aria-pressed={fixed}
          aria-label={t(fixed ? 'cv.params.seedFree' : 'cv.params.seedFix')} title={t(fixed ? 'cv.params.seedFree' : 'cv.params.seedFix')} onClick={() => toggleStripSeed(separate ? 'inpaint' : 'base')}>
          <Icon name={fixed ? 'lock' : 'unlock'} size={14} />
        </button>
      </span>
    </div>
  </>;
}

/** What a view of the desk holds: the model (and output) block, the size block, the rest of the settings. */
export function DeskBody({ mode, view }: { mode: 't2i' | 'i2i' | 'inpaint'; view: DeskView }) {
  const inpaint = mode === 'inpaint';
  const separate = useAppStore(state => inpaint && !!state.inpaintRecipe);
  const model = useAppStore(state => inpaint ? state.inpaintModel : state.params.model);
  const withModel = view === 'model' || view === 'all';
  return <>
    {withModel && (inpaint ? <InpaintModel /> : <ModelSection />)}
    {view !== 'model' && <ParamsSection part={view === 'all' ? undefined : view} scope={separate ? 'inpaint' : 'base'} lockSizeToSource={inpaint} imageToImage={mode === 'i2i'} effortModel={model} />}
    {withModel && !inpaint && <OutputSection />}
  </>;
}

/**
 * The strip's one-click seed switch: a random seed becomes fixed at the seed of the last image (filled in after each
 * one; a fresh one before any), a fixed one goes back to random (its value stays for the next fix).
 */
export function toggleStripSeed(scope: RecipeScope) {
  const state = useAppStore.getState();
  const inpaint = scope === 'inpaint' && !!state.inpaintRecipe;
  const params = inpaint ? state.inpaintRecipe! : state.params;
  const set = <K extends keyof GenerateParams>(key: K, value: GenerateParams[K]) => { if (inpaint) state.setInpaintRecipeParam(key, value); else state.setParam(key, value); };
  if (params.seedMode === 'fixed') { set('seedMode', 'random'); return; }
  if (!(params.seed > 0)) set('seed', Math.floor(Math.random() * MAX_NAI_SEED) + 1);
  set('seedMode', 'fixed');
}

/** The three sizes of the prototype, then the other sizes of the old size list. */
const MAIN_SIZES = [
  { key: 'cv.size.portrait', width: 832, height: 1216 }, { key: 'cv.size.landscape', width: 1216, height: 832 }, { key: 'cv.size.square', width: 1024, height: 1024 },
] as const;
const MORE_SIZES: Array<[number, number]> = [[1024, 1536], [1536, 1024], [1472, 1472], [1088, 1920], [1920, 1088], [512, 768], [768, 512], [640, 640]];

/**
 * The technical settings the reset puts back to their defaults: sampling, quality and the advanced switches. The
 * manuscript (Style, prompts, characters), the model, the size, the seed and the output settings are not among them.
 */
export const TECHNICAL_PARAM_KEYS = ['steps', 'cfgScale', 'cfgRescale', 'sampler', 'noiseSchedule', 'ucPreset', 'qualityToggle', 'qualityPreset',
  'transparentBackground', 'smea', 'smeaDyn', 'variety', 'effort'] as const satisfies readonly (keyof GenerateParams)[];

/** Resets the technical settings of a recipe (High effort included); returns its undo, or null when all were default. */
export function resetTechnicalParams(scope: RecipeScope): GuardedStep<RecipeFields> | null {
  const read = (): RecipeFields => ({ recipe: pickRecipe(useAppStore.getState(), scope, TECHNICAL_PARAM_KEYS) });
  const before = read();
  writeRecipeFields(scope, Object.fromEntries(TECHNICAL_PARAM_KEYS.map(key => [key, DEFAULT_PARAMS[key]])) as Partial<GenerateParams>);
  return recipeStep(scope, read, before, read());
}

/**
 * Size, steps, guidance, sampler, seed, quality tags, UC preset and the advanced settings (prototype 13; the old
 * advanced dialog is folded in under 高级). Every control writes the same store fields with the same limits as the old
 * panel and dialog; imageToImage adds the old output-size mode of Img2Img. part: only the size block (画幅) or only
 * the rest (采样: sampling, seed, quality, advanced); all of it when absent.
 */
export function ParamsSection({ imageToImage = false, scope = 'base', lockSizeToSource = false, effortModel, part }: { imageToImage?: boolean; scope?: RecipeScope; lockSizeToSource?: boolean; effortModel?: string; part?: 'size' | 'sampling' }) {
  const { t, language } = useUiText();
  const { params, setParam } = useRecipe(scope);
  // V5 Full Medium effort fixes steps, sampler, UC preset and CFG rescale: shown at their fixed values, not editable
  // (the stored values stay and come back on High). effortModel: the execution model (inpaint: the inpainting model).
  const medium = naiEffortOf(params, effortModel ?? params.model) === 'medium';
  const fixedTip = medium ? t('cv.effort.fixed') : undefined;
  const shown = medium ? { steps: NAI_MEDIUM_FIXED.steps, sampler: NAI_MEDIUM_FIXED.sampler as GenerateParams['sampler'], ucPreset: NAI_MEDIUM_FIXED.ucPreset as GenerateParams['ucPreset'], cfgRescale: NAI_MEDIUM_FIXED.cfgRescale }
    : { steps: params.steps, sampler: params.sampler, ucPreset: params.ucPreset, cfgRescale: params.cfgRescale };
  const groups = useDraftGroups();
  const inpaintRecipe = scope === 'inpaint';
  const marked = inpaintRecipe ? groups.has('inpaintParams') : groups.has('size') || groups.has('seed') || groups.has('params');
  const draftWidth = useDraftValue(inpaintRecipe ? 'inpaintRecipe.width' : 'params.width') as number | undefined;
  const draftHeight = useDraftValue(inpaintRecipe ? 'inpaintRecipe.height' : 'params.height') as number | undefined;
  const draftSeed = useDraftValue(inpaintRecipe ? 'inpaintRecipe.seed' : 'params.seed') as number | undefined;
  const draftSeedMode = useDraftValue(inpaintRecipe ? 'inpaintRecipe.seedMode' : 'params.seedMode') as string | undefined;
  const seedMarked = draftSeed !== undefined || draftSeedMode !== undefined;
  const targetW = draftWidth ?? params.width, targetH = draftHeight ?? params.height;
  const sizeMarked = draftWidth !== undefined || draftHeight !== undefined;
  const { source, sizeMode, adaptive, size } = useCanvasSize(lockSizeToSource ? 'inpaint' : imageToImage ? 'i2i' : 't2i', params);
  const setSizeMode = useAppStore(state => state.setI2ISizeMode);
  const noiseSeed = useAppStore(state => state.i2iParams.extraNoiseSeed);
  const setI2IParam = useAppStore(state => state.setI2IParam);
  const custom = () => { if (imageToImage) setSizeMode('custom'); };
  const setSize = (width: number, height: number) => { custom(); setParam('width', width); setParam('height', height); };
  const isSize = (width: number, height: number) => !adaptive && params.width === width && params.height === height;
  const v5 = isNAIV5Model(params.model);
  const quality: QualityPreset = !v5 && params.qualityPreset === 'light' ? 'standard' : params.qualityPreset;
  const moreEntries: MenuEntry[] = MORE_SIZES.map(([width, height]) => ({ id: `${width}x${height}`, label: `${width} × ${height}`, checked: isSize(width, height), onSelect: () => setSize(width, height) }));
  const samplerOptions = NAI_SAMPLERS.map(item => { const label = optionLabel(language, item.value, item.label); return { value: item.value as GenerateParams['sampler'], label: label.name, hint: label.hint }; });
  const ucOptions = NAI_UC_PRESETS.map(item => { const label = optionLabel(language, item.value, item.label); return { value: item.value as GenerateParams['ucPreset'], label: label.name, hint: label.hint }; });
  const noiseOptions = (['native', 'karras', 'exponential'] as const).map(value => ({ value, label: optionLabel(language, value, value[0].toUpperCase() + value.slice(1)).name }));
  // Sampling and quality only (the manuscript, model, size and seed stay), at once, with a one-step undo.
  const resetParams = () => {
    const step = resetTechnicalParams(scope);
    if (step) showStepToast(t, t('cv.resetDone'), step);
    else showToast({ message: t('cv.resetNone') });
  };
  const showSize = part !== 'sampling', showSampling = part !== 'size';

  return <Section className="cv-technical" testId="cv-params" changed={marked} badge={marked ? <DraftBadge /> : undefined}>
    {showSize && <>
    {imageToImage && source && <div className="cv-i2i-size">
      <Labeled label={t('cv.i2i.sizeMode')} value={adaptive && size ? t('cv.i2i.adaptiveSize', { source: `${source.width}×${source.height}`, output: `${size.width}×${size.height}` }) : undefined}>
        <Seg<'adaptive' | 'custom'> full size="sm" label={t('cv.i2i.sizeMode')} value={sizeMode} onChange={setSizeMode} options={[{ value: 'adaptive', label: t('cv.i2i.adaptive') }, { value: 'custom', label: t('cv.i2i.custom') }]} />
      </Labeled>
    </div>}
    {lockSizeToSource ? source && <div className="cv-note" data-testid="cv-size-locked"><Icon name="image" size={14} /><span>{t('cv.size.locked', { size: `${source.width}×${source.height}` })}</span></div> : <>
    <div className="cv-sizes" role="group" aria-label={t('cv.size')}>
      {MAIN_SIZES.map(size => {
        const target = sizeMarked && targetW === size.width && targetH === size.height;
        return <button key={size.key} type="button" className={clsx('cv-size', isSize(size.width, size.height) && 'is-on', target && 'is-draft')} aria-pressed={isSize(size.width, size.height)} data-testid={`cv-size-${size.width}x${size.height}`} onClick={() => setSize(size.width, size.height)}>
          <b>{t(size.key)}</b><span className="ui-num">{size.width}×{size.height}</span>{target ? <i className="cv-draft-dot">{t('cv.draft.badge')}</i> : null}
        </button>;
      })}
    </div>
    {sizeMarked && !MAIN_SIZES.some(size => size.width === targetW && size.height === targetH) && <p className="cv-draft-line ui-num">{t('cv.draft.badge')} → {targetW}×{targetH}</p>}
    <div className="cv-size-row">
      <NumberField label={t('cv.size.width')} value={params.width} min={NAI_MIN_DIMENSION} max={maxNAIDimensionFor(params.height)} step={NAI_DIMENSION_STEP} normalize={value => snapNAIDimensionWithinArea(value, params.height, params.width)} onCommit={value => { custom(); setParam('width', value); }} />
      <span className="ui-faint">×</span>
      <NumberField label={t('cv.size.height')} value={params.height} min={NAI_MIN_DIMENSION} max={maxNAIDimensionFor(params.width)} step={NAI_DIMENSION_STEP} normalize={value => snapNAIDimensionWithinArea(value, params.width, params.height)} onCommit={value => { custom(); setParam('height', value); }} />
      <MenuButton entries={moreEntries} label={t('cv.size.more')} placement="bottom-end">{trigger => <button {...trigger} type="button" className="cv-hact" title={t('cv.size.hint')}>{t('cv.size.more')}<Icon name="down" size={12} /></button>}</MenuButton>
    </div>
    </>}
    </>}
    {showSampling && <>
    <div className="cv-pgrid">
      <SliderField label={t('cv.steps')} value={shown.steps} min={1} max={50} step={1} normalize={value => Math.min(50, Math.max(1, Math.round(value)))} onChange={value => setParam('steps', value)} testId="cv-steps" disabled={medium} title={fixedTip} />
      <SliderField label={t('cv.cfg')} value={params.cfgScale} min={1} max={10} step={0.1} normalize={value => Math.min(10, Math.max(1, value))} onChange={value => setParam('cfgScale', Math.min(10, Math.max(1, value)))} format={value => value.toFixed(1)} testId="cv-cfg" />
      <Labeled label={t('cv.sampler')}><Select<GenerateParams['sampler']> label={t('cv.sampler')} value={shown.sampler} options={samplerOptions} onChange={value => setParam('sampler', value)} disabled={medium} testId="cv-sampler" /></Labeled>
      <Labeled label={t('cv.uc')}><Select<GenerateParams['ucPreset']> label={t('cv.uc')} value={shown.ucPreset} options={ucOptions} onChange={value => setParam('ucPreset', value)} placement="bottom-end" disabled={medium} testId="cv-uc-preset" /></Labeled>
      {supportsNAINoiseScheduleControl(params.model) && <Labeled label={t('cv.noise')}><Select<string> testId="cv-noise" label={t('cv.noise')} value={params.noiseSchedule} options={noiseOptions} onChange={value => setParam('noiseSchedule', value)} placement="bottom-end" /></Labeled>}
    </div>
    {medium && <p className="cv-note" data-testid="cv-effort-fixed">{t('cv.effort.fixed')}</p>}
    <div className={clsx('cv-seed', seedMarked && 'is-marked')} data-testid="cv-seed">
      <div className="cv-pf-l"><span>{t('cv.seed')}{seedMarked ? <em className="cv-draft-line"> {t('cv.draft.badge')} → {(draftSeedMode ?? params.seedMode) === 'random' ? t('cv.seed.random') : String(draftSeed ?? params.seed)}</em> : null}</span>
        <Seg<'random' | 'fixed'> size="sm" label={t('cv.seed.mode')} value={params.seedMode} onChange={value => setParam('seedMode', value)} options={[{ value: 'random', label: t('cv.seed.random') }, { value: 'fixed', label: t('cv.seed.fixed') }]} />
      </div>
      {params.seedMode === 'fixed'
        ? <div className="cv-row"><NumberField label={t('cv.seed.value')} value={params.seed} min={0} max={MAX_NAI_SEED} normalize={value => Math.min(MAX_NAI_SEED, Math.max(0, value))} onCommit={value => setParam('seed', value)} className="cv-grow" />
          <button type="button" className="cv-iconbtn" aria-label={t('cv.seed.reroll')} title={t('cv.seed.reroll')} onClick={() => setParam('seed', Math.floor(Math.random() * MAX_NAI_SEED) + 1)}><Icon name="dice" size={15} /></button></div>
        : <p className="cv-hint ui-faint">{t('cv.seed.randomTip')}</p>}
    </div>
    {imageToImage && <Labeled label={t('cv.i2i.noiseSeed')}>
      <NumberField label={t('cv.i2i.noiseSeed')} value={noiseSeed} min={0} normalize={value => Math.max(0, value)} onCommit={value => setI2IParam('extraNoiseSeed', value)} />
    </Labeled>}
    <div className="cv-quality">
      <div className="cv-pf-l"><span title={t('cv.quality.tip')}>{t('cv.quality')}</span>
        {v5 && <label className="cv-inline-toggle" title={t('cv.transparentTip')}><span>{t('cv.transparent')}</span><Toggle checked={params.transparentBackground} label={t('cv.transparent')} onChange={value => setParam('transparentBackground', value)} /></label>}
      </div>
      <Seg<QualityPreset> full size="sm" label={t('cv.quality')} value={quality} onChange={value => setParam('qualityPreset', value)} options={[
        { value: 'standard', label: t('cv.quality.standard') }, { value: 'light', label: t('cv.quality.light'), disabled: !v5, title: v5 ? undefined : t('cv.quality.lightV5') }, { value: 'none', label: t('cv.quality.none') },
      ]} />
    </div>
    <Disclosure summary={t('cv.adv')} className="cv-adv">
      <Labeled label={t('cv.cfgRescale')}><NumberField label={t('cv.cfgRescale')} value={shown.cfgRescale} min={0} max={1} step={0.01} normalize={value => Math.min(1, Math.max(0, value))} onCommit={value => setParam('cfgRescale', value)} disabled={medium} /></Labeled>
      {supportsNAIVariety(params.model) && <label className="cv-inline-toggle cv-inline-toggle--row"><span>{t('cv.variety')}</span><Toggle checked={params.variety} label={t('cv.variety')} onChange={value => setParam('variety', value)} /></label>}
      {!isNAIV4PlusModel(params.model) && <>
        <label className="cv-inline-toggle cv-inline-toggle--row" title={t('cv.smeaTip')}><span>{t('cv.smea')}</span><Toggle checked={params.smea} label={t('cv.smea')} onChange={value => setParam('smea', value)} /></label>
        <label className="cv-inline-toggle cv-inline-toggle--row" title={t('cv.smeaTip')}><span>{t('cv.smeaDyn')}</span><Toggle checked={params.smeaDyn} label={t('cv.smeaDyn')} onChange={value => setParam('smeaDyn', value)} /></label>
      </>}
      <AssemblyStatus scope={scope} />
      <Button size="sm" variant="ghost" icon="restore" title={t('cv.resetTip')} onClick={resetParams} data-testid="cv-reset-params">{t('cv.reset')}</Button>
    </Disclosure>
    </>}
  </Section>;
}

/**
 * The old adoptPromptAssemblyV1: switches a recipe to the literal joining (promptAssemblyVersion 1) and nothing else;
 * the store persists it as every parameter. false when the scope has no recipe (inpaint without its separate one).
 */
export function adoptPromptAssemblyV1(scope: RecipeScope): boolean {
  const state = useAppStore.getState();
  if (scope === 'inpaint') {
    if (!state.inpaintRecipe) return false;
    state.setInpaintRecipeParam('promptAssemblyVersion', 1);
    return true;
  }
  state.setParam('promptAssemblyVersion', 1);
  return true;
}

/** The old PromptAssemblyControl: how the prompt fields are joined, and the switch to the literal joining. */
function AssemblyStatus({ scope }: { scope: RecipeScope }) {
  const { t } = useUiText();
  const { params } = useRecipe(scope);
  const literal = params.promptAssemblyVersion === 1;
  // The literal joining (v1) says so in a line, as the old status did.
  if (literal) return <div className="cv-asm-v1 ui-faint" data-prompt-assembly="v1">{t('cv.asm.v1')}</div>;
  const strict = params.preservePromptText === true;
  return <div className="cv-note" data-prompt-assembly={strict ? 'strict' : 'legacy'}>
    <span>{t(strict ? 'cv.asm.strict' : 'cv.asm.legacy')}</span>
    <Button size="sm" onClick={() => adoptPromptAssemblyV1(scope)}>{t('cv.asm.adopt')}</Button>
    <small className="ui-faint">{t(strict ? 'cv.asm.strictHint' : 'cv.asm.adoptHint')}</small>
  </div>;
}

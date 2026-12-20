import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
// The UI kit's portal renders nothing on the server; render popovers in place so their markup can be read.
vi.mock('../ui/Portal', () => ({ UiPortal: ({ children }: { children: unknown }) => children, uiPortalRoot: () => null }));

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { useAppStore } from '../store';
import { DEFAULT_PARAMS, type GenerateParams, type StylePromptPreset } from '../types';
import { uiText } from '../ui/i18n';
import { applyLibraryItem } from '../asset-library/apply';
import type { AssetItem } from '../asset-library/types';
import { undoStep } from './guarded-undo';
import { DeskBody, ParamStrip, ParamsSection, TECHNICAL_PARAM_KEYS, deskViewOf, pressStrip, resetTechnicalParams, toggleStripSeed } from './sections/params';
import { StylePresetPicker } from './sections/style-presets';
import { StyleSection } from './sections/prompt';
import { findActiveStylePreset } from '../style-preset';
import { applyStylePresetToCanvas, stylePresetApplyOptions, toggleStylePresetOnCanvas, writeRecipeFields } from './style-preset-apply';

const zh = (key: Parameters<typeof uiText>[1], params?: Parameters<typeof uiText>[2]) => uiText('zh', key, params);
const en = (key: Parameters<typeof uiText>[1], params?: Parameters<typeof uiText>[2]) => uiText('en', key, params);
const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const state = () => useAppStore.getState();

/** A recipe whose every technical setting is off its default, with a manuscript, model, size, seed and output of its own. */
const worked: GenerateParams = {
  ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', stylePrompt: 'ink wash', positivePrompt: 'adult archer, forest', negativePrompt: 'blurry',
  width: 1216, height: 832, seed: 4242, seedMode: 'fixed', fileNamePrefix: 'archer',
  steps: 40, cfgScale: 8.5, cfgRescale: .4, sampler: 'k_dpmpp_2m', noiseSchedule: 'exponential', ucPreset: 1, qualityPreset: 'light', qualityToggle: true,
  transparentBackground: true, smea: true, smeaDyn: true, variety: true, effort: 'medium',
};
const settings = (extra: Record<string, unknown> = {}) => ({ language: 'zh-CN', modelMode: 'anime', lockStylePrompt: false, lockNegativePrompt: false, ...extra }) as never;
const setSetting = vi.fn();

beforeEach(() => {
  setSetting.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('window', { naiDesktop: { setSetting }, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout });
  useAppStore.setState({ ...useAppStore.getInitialState(), settings: settings(), params: { ...worked }, inpaintRecipe: null, inpaintModel: 'nai-diffusion-5-full-inpainting',
    charCaptions: [{ id: 'first', prompt: 'adult archer', negativePrompt: '', useCoords: false, x: .5, y: .5 }, { id: 'second', prompt: 'adult squire', negativePrompt: '', useCoords: false, x: .5, y: .5 }] }, true);
});
afterEach(() => vi.unstubAllGlobals());

describe('reset of the sampling and quality settings', () => {
  it('puts only the technical whitelist back to its defaults; manuscript, model, size, seed and output stay', () => {
    const before = state().params;
    const step = resetTechnicalParams('base');
    const after = state().params;
    for (const key of TECHNICAL_PARAM_KEYS) expect(after[key], key).toEqual(DEFAULT_PARAMS[key]);
    expect(after.effort).toBeUndefined(); // High
    for (const key of ['model', 'stylePrompt', 'positivePrompt', 'negativePrompt', 'width', 'height', 'seed', 'seedMode', 'fileNamePrefix', 'promptAssemblyVersion'] as const) expect(after[key], key).toEqual(before[key]);
    expect(state().charCaptions.map(caption => caption.prompt)).toEqual(['adult archer', 'adult squire']);
    expect(step).not.toBeNull();
    // A second reset changes nothing and offers no undo.
    expect(resetTechnicalParams('base')).toBeNull();
  });

  it('is undone in one step, exactly (Medium and light quality included), and only while untouched since', () => {
    const step = resetTechnicalParams('base')!;
    expect(undoStep(step, zh)).toBe(true);
    expect(state().params).toEqual(worked);
    // Edited since the reset: the undo refuses and keeps the edit.
    const again = resetTechnicalParams('base')!;
    state().setParam('steps', 12);
    expect(undoStep(again, zh)).toBe(false);
    expect(state().params.steps).toBe(12);
    expect(state().params.cfgScale).toBe(DEFAULT_PARAMS.cfgScale);
    // A prompt edit is not a field of the reset: the undo still works and keeps the new prompt.
    state().setParam('steps', DEFAULT_PARAMS.steps);
    const third = resetTechnicalParams('base');
    expect(third).toBeNull();
    useAppStore.setState({ params: { ...worked } });
    const fourth = resetTechnicalParams('base')!;
    state().setParam('positivePrompt', 'adult archer, river');
    expect(undoStep(fourth, zh)).toBe(true);
    expect(state().params).toEqual({ ...worked, positivePrompt: 'adult archer, river' });
  });

  it('resets the separate inpaint recipe alone and leaves the base recipe and the inpaint model', () => {
    useAppStore.setState({ inpaintRecipe: { ...worked, stylePrompt: 'local', seed: 9 } });
    const step = resetTechnicalParams('inpaint')!;
    expect(state().params).toEqual(worked);
    expect(state().inpaintRecipe).toMatchObject({ steps: DEFAULT_PARAMS.steps, sampler: DEFAULT_PARAMS.sampler, qualityPreset: 'standard', stylePrompt: 'local', seed: 9, width: 1216 });
    expect(state().inpaintRecipe!.effort).toBeUndefined();
    expect(state().inpaintModel).toBe('nai-diffusion-5-full-inpainting');
    expect(undoStep(step, zh)).toBe(true);
    expect(state().inpaintRecipe).toMatchObject({ steps: 40, sampler: 'k_dpmpp_2m', qualityPreset: 'light', effort: 'medium', variety: true });
  });

  it('never restores a discarded inpaint recipe into the base if both now have matching defaults', () => {
    useAppStore.setState({ params: { ...DEFAULT_PARAMS }, inpaintRecipe: { ...worked } });
    const undo = resetTechnicalParams('inpaint')!;
    useAppStore.setState({ inpaintRecipe: null });
    expect(undoStep(undo, zh)).toBe(false);
    expect(state().params).toEqual(DEFAULT_PARAMS);
  });

  it('is one direct button with the new copy, without the old confirmation, in both languages', () => {
    const html = renderToStaticMarkup(<ParamsSection />);
    expect(html).toContain('data-testid="cv-reset-params"');
    expect(text(html)).toContain('恢复采样与质量默认（保留手稿内容）');
    expect(html).not.toContain('ui-modal');
    expect(zh('cv.resetTip')).toMatch(/手稿.*模型.*尺寸.*种子/);
    useAppStore.setState({ settings: settings({ language: 'en-US' }) });
    expect(text(renderToStaticMarkup(<ParamsSection />))).toContain(en('cv.reset'));
    for (const key of ['cv.reset', 'cv.resetTip', 'cv.resetDone', 'cv.resetNone'] as const) expect(CJK.test(en(key)), key).toBe(false);
  });
});

describe('the recipe writer behind the undos', () => {
  it('writes the model before what it resets and the quality switch before the preset, so a restore is exact', () => {
    // Undoing a switch away from V5 must bring light quality and transparency back after the model.
    useAppStore.setState({ params: { ...worked, model: 'nai-diffusion-4-5-full', qualityPreset: 'standard', transparentBackground: false, effort: undefined } });
    writeRecipeFields('base', { transparentBackground: true, qualityPreset: 'light', qualityToggle: true, effort: 'medium', model: 'nai-diffusion-5-full' });
    expect(state().params).toMatchObject({ model: 'nai-diffusion-5-full', qualityPreset: 'light', qualityToggle: true, transparentBackground: true, effort: 'medium' });
    writeRecipeFields('base', { qualityToggle: false, qualityPreset: 'none' });
    expect(state().params).toMatchObject({ qualityPreset: 'none', qualityToggle: false });
    writeRecipeFields('base', { qualityToggle: true, qualityPreset: 'light' });
    expect(state().params).toMatchObject({ qualityPreset: 'light', qualityToggle: true });
  });
});

describe('applying a Style preset from the canvas', () => {
  const preset = (extra: Partial<StylePromptPreset> = {}) => ({ id: 'p', name: 'Sumi', group: '', createdAt: '', prompt: 'sumi-e', negativePrompt: 'photo', characterStylePrompt: 'brush', params: { steps: 23, sampler: 'k_euler', qualityPreset: 'none' }, ...extra }) as unknown as StylePromptPreset;
  const canvas = { withParams: true, allowText: false, keepLocked: true };

  it('writes style, negative, settings and the first character’s prefix, and undoes all of it in one step', async () => {
    const written = await applyStylePresetToCanvas(preset(), 'base', canvas);
    expect(written).toMatchObject({ style: true, negative: true, params: ['steps', 'sampler', 'qualityPreset'], character: true, kept: [] });
    expect(state().params).toMatchObject({ stylePrompt: 'sumi-e', negativePrompt: 'photo', steps: 23, sampler: 'k_euler', qualityPreset: 'none', qualityToggle: false });
    expect(state().charCaptions.map(caption => caption.prompt)).toEqual(['brush, adult archer', 'adult squire']);
    expect(setSetting.mock.calls.filter(([key]) => key !== 'lastGenerationState')).toEqual([]);
    expect(undoStep(written.step!, zh)).toBe(true);
    expect(state().params).toEqual(worked);
    expect(state().charCaptions.map(caption => caption.prompt)).toEqual(['adult archer', 'adult squire']);
  });

  it('keeps a locked Style (and with it the character prefix) and a locked negative, without touching their saved copies', async () => {
    useAppStore.setState({ settings: settings({ lockStylePrompt: true, lockNegativePrompt: true, savedStylePrompt: 'ink wash', savedNegativePrompt: 'blurry' }) });
    const written = await applyStylePresetToCanvas(preset(), 'base', canvas);
    expect(written).toMatchObject({ style: false, negative: false, character: false, kept: ['stylePrompt', 'negativePrompt'], params: ['steps', 'sampler', 'qualityPreset'] });
    expect(state().params).toMatchObject({ stylePrompt: 'ink wash', negativePrompt: 'blurry', steps: 23 });
    expect(state().charCaptions[0].prompt).toBe('adult archer');
    expect(setSetting.mock.calls.map(([key]) => key)).not.toContain('savedStylePrompt');
    expect(setSetting.mock.calls.map(([key]) => key)).not.toContain('savedNegativePrompt');
    expect(undoStep(written.step!, zh)).toBe(true);
    expect(state().params).toEqual(worked);
    // Everything the preset has is locked: nothing changes and there is nothing to undo.
    const only = await applyStylePresetToCanvas(preset({ negativePrompt: '', characterStylePrompt: '', params: undefined }), 'base', canvas);
    expect(only).toMatchObject({ kept: ['stylePrompt'], step: null });
    expect(state().params).toEqual(worked);
  });

  it('does not undo a preset over a lock placed after applying it', async () => {
    const written = await applyStylePresetToCanvas(preset(), 'base', canvas);
    useAppStore.setState({ settings: settings({ lockStylePrompt: true }) });
    expect(undoStep(written.step!, zh)).toBe(false);
    expect(state().params.stylePrompt).toBe('sumi-e');
  });

  it('has no locks in the separate inpaint recipe and never touches characters there', async () => {
    useAppStore.setState({ settings: settings({ lockStylePrompt: true, lockNegativePrompt: true }), inpaintRecipe: { ...worked, stylePrompt: 'local' } });
    const written = await applyStylePresetToCanvas(preset({ params: { model: 'nai-diffusion-4-5-full', steps: 23 } } as never), 'inpaint', canvas);
    expect(written).toMatchObject({ style: true, negative: true, kept: [], character: false, params: ['steps'] });
    expect(state().inpaintRecipe).toMatchObject({ stylePrompt: 'sumi-e', negativePrompt: 'photo', steps: 23, model: worked.model });
    expect(state().params).toEqual(worked);
    expect(undoStep(written.step!, zh)).toBe(true);
    expect(state().inpaintRecipe).toMatchObject({ stylePrompt: 'local', negativePrompt: 'blurry', steps: 40 });
  });

  it('switches the family for a recommended model before writing anything, and the undo switches it back with what the model reset', async () => {
    const furry = preset({ params: { model: 'nai-diffusion-furry-3' } } as never);
    const written = await applyStylePresetToCanvas(furry, 'base', canvas);
    expect(setSetting.mock.calls.filter(([key]) => key === 'modelMode')).toEqual([['modelMode', 'furry']]);
    // The picker reads the family back from the host; here the store takes it as the host now holds it.
    useAppStore.setState({ settings: { ...state().settings!, modelMode: 'furry' } });
    expect(state().params).toMatchObject({ model: 'nai-diffusion-furry-3', qualityPreset: 'standard', transparentBackground: false });
    expect(state().params.effort).toBeUndefined();
    expect(undoStep(written.step!, zh)).toBe(true);
    expect(state().params).toEqual(worked);
    expect(state().settings?.modelMode).toBe('anime');
    expect(setSetting).toHaveBeenLastCalledWith('modelMode', 'anime');
  });

  it('changes nothing when a host write fails, and refuses its undo once a touched field was edited', async () => {
    setSetting.mockImplementation(async (key: string) => { if (key === 'modelMode') throw new Error('disk full'); });
    await expect(applyStylePresetToCanvas(preset({ params: { model: 'nai-diffusion-furry-3' } } as never), 'base', canvas)).rejects.toThrow('disk full');
    expect(state().params).toEqual(worked);
    expect(state().charCaptions[0].prompt).toBe('adult archer');
    setSetting.mockResolvedValue(undefined);
    const written = await applyStylePresetToCanvas(preset(), 'base', canvas);
    state().updateCharCaption('first', { prompt: 'brush, adult archer, bow' });
    expect(undoStep(written.step!, zh)).toBe(false);
    expect(state().params.stylePrompt).toBe('sumi-e');
    // Applying the same preset again changes nothing: no undo.
    const twice = await applyStylePresetToCanvas(preset({ characterStylePrompt: '' }), 'base', canvas);
    expect(twice.step).toBeNull();
  });

  it('leaves the library’s apply as it was: a locked field takes the text and its saved copy follows, host writes first', async () => {
    const item = (payload: Record<string, unknown>) => ({ kind: 'style_preset', id: 'fixture', archived: false, payload }) as unknown as AssetItem;
    const store = { params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-4-5-full', negativePrompt: 'blurry' }, inpaintRecipe: null, settings: { lockStylePrompt: true, lockNegativePrompt: true } as Record<string, unknown>,
      charCaptions: [], setParam: vi.fn(), setInpaintRecipeParam: vi.fn(), updateCharCaption: vi.fn() };
    const api = { setSetting: vi.fn().mockResolvedValue(undefined), readReferencePreset: vi.fn() };
    expect(await applyLibraryItem(item({ prompt: 'ink', negativePrompt: '3d' }), 'base', store as never, api as never)).toBe('替换基础风格（含负面提示词）完成，尚未生成。');
    expect(api.setSetting.mock.calls).toEqual([['savedStylePrompt', 'ink'], ['savedNegativePrompt', '3d']]);
    expect(store.setParam.mock.calls).toEqual([['stylePrompt', 'ink'], ['negativePrompt', '3d']]);
    // Its settings switch and the family switch keep their order: host first, then style, model.
    store.setParam.mockClear(); api.setSetting.mockClear(); store.settings = { stylePresetApplyParams: true, modelMode: 'anime' };
    await applyLibraryItem(item({ prompt: 'ink', params: { model: 'nai-diffusion-furry-3' } }), 'base', store as never, api as never);
    expect(api.setSetting.mock.calls).toEqual([['modelMode', 'furry']]);
    expect(store.setParam.mock.calls).toEqual([['stylePrompt', 'ink'], ['model', 'nai-diffusion-furry-3']]);
    expect(stylePresetApplyOptions(store.settings as never)).toEqual({ withParams: true, allowText: false });
  });

  it('says in the picker which locked fields presets leave alone, only for the base recipe', () => {
    const anchor = { current: null };
    const html = () => renderToStaticMarkup(<StylePresetPicker open anchor={anchor} onClose={() => {}} />);
    expect(html()).not.toContain('data-testid="cv-style-locked"');
    useAppStore.setState({ settings: settings({ lockStylePrompt: true, lockNegativePrompt: true }) });
    expect(text(html())).toContain(zh('cv.style.lockNote', { parts: '风格、负面' }));
    useAppStore.setState({ inpaintRecipe: { ...worked } });
    expect(renderToStaticMarkup(<StylePresetPicker open scope="inpaint" anchor={anchor} onClose={() => {}} />)).not.toContain('data-testid="cv-style-locked"');
    // The picker keeps locks; the shared apply call stays as the library and the consistency check expect.
    const source = readFileSync(path.resolve(__dirname, 'sections', 'style-presets.tsx'), 'utf8');
    expect(source).toContain('keepLocked: true');
    expect(source).toContain('await applyStylePresetToCanvas(preset, scope, options)');
    expect(source).toContain('showStepToast(');
  });
});

describe('switching the modules of the Style preset in use', () => {
  const moduled = (extra: Partial<StylePromptPreset> = {}) => ({ id: 'mod', name: 'Ink', group: '', createdAt: '', prompt: 'ink lineart', negativePrompt: '3d', characterStylePrompt: 'brush',
    textStylePrompt: 'no text', textNegativePrompt: 'text', params: { steps: 23 },
    modules: [{ id: 'rim', name: 'Rim', prompt: 'rim lighting', negativePrompt: 'flat lighting' }, { id: 'grain', name: 'Grain', enabled: false, prompt: 'film grain' }, { id: 'clean', name: 'Clean', negativePrompt: 'jpeg artifacts' }], ...extra }) as unknown as StylePromptPreset;
  const canvas = { withParams: false, allowText: false, keepLocked: true };
  const live = (scope: 'base' | 'inpaint' = 'base') => { const recipe = scope === 'inpaint' ? state().inpaintRecipe! : state().params; return findActiveStylePreset([moduled()], recipe.stylePrompt, recipe.negativePrompt)!; };

  it('rewrites only the texts a switch changes, leaves settings and characters, and undoes in one step', async () => {
    await applyStylePresetToCanvas(moduled(), 'base', canvas);
    expect(state().params).toMatchObject({ stylePrompt: 'ink lineart, rim lighting, no text', negativePrompt: '3d, flat lighting, jpeg artifacts, text' });
    const applied = { ...state().params }, captions = state().charCaptions.map(caption => caption.prompt);
    const { preset, match } = live();
    expect(match).toMatchObject({ mods: { rim: true, grain: false, clean: true }, negativeMatched: 'exact', allowText: false });
    const off = toggleStylePresetOnCanvas(preset, match, { mods: { ...match.mods, rim: false } }, 'base');
    expect(off).toMatchObject({ style: true, negative: true, kept: [] });
    expect(state().params).toEqual({ ...applied, stylePrompt: 'ink lineart, no text', negativePrompt: '3d, jpeg artifacts, text' });
    expect(state().charCaptions.map(caption => caption.prompt)).toEqual(captions);
    expect(setSetting.mock.calls.filter(([key]) => key !== 'lastGenerationState')).toEqual([]);
    // Read back from the texts: the same preset, rim off.
    expect(live().match.mods).toEqual({ rim: false, grain: false, clean: true });
    // A module with Style tags only leaves the negative prompt as it is.
    const grain = toggleStylePresetOnCanvas(preset, live().match, { mods: { ...live().match.mods, grain: true } }, 'base');
    expect(grain).toMatchObject({ style: true, negative: false });
    expect(state().params.stylePrompt).toBe('ink lineart, film grain, no text');
    expect(undoStep(grain.step!, zh)).toBe(true);
    expect(undoStep(off.step!, zh)).toBe(true);
    expect(state().params).toEqual(applied);
    // Back to the defaults and the text choice: both channels at once.
    toggleStylePresetOnCanvas(preset, live().match, { mods: { rim: false, grain: true, clean: false } }, 'base');
    toggleStylePresetOnCanvas(preset, live().match, { mods: {} }, 'base');
    expect(state().params).toEqual(applied);
    const text = toggleStylePresetOnCanvas(preset, live().match, { allowText: true }, 'base');
    expect(state().params).toMatchObject({ stylePrompt: 'ink lineart, rim lighting', negativePrompt: '3d, flat lighting, jpeg artifacts' });
    expect(live().match.allowText).toBe(true);
    expect(undoStep(text.step!, zh)).toBe(true);
  });

  it('keeps the user’s own negative tags after the preset’s, and leaves a negative written by hand alone', async () => {
    await applyStylePresetToCanvas(moduled({ textNegativePrompt: '' }), 'base', canvas);
    useAppStore.setState({ params: { ...state().params, negativePrompt: '3d, flat lighting, jpeg artifacts, bad hands' } });
    const preset = moduled({ textNegativePrompt: '' });
    const at = () => findActiveStylePreset([preset], state().params.stylePrompt, state().params.negativePrompt)!.match;
    expect(at()).toMatchObject({ negativeMatched: 'prefix', negativeTail: 'bad hands' });
    toggleStylePresetOnCanvas(preset, at(), { mods: { ...at().mods, rim: false } }, 'base');
    expect(state().params.negativePrompt).toBe('3d, jpeg artifacts, bad hands');
    // With every negative part off only the user’s tags stay.
    toggleStylePresetOnCanvas({ ...preset, negativePrompt: '' }, { ...at(), negativeMatched: 'prefix', negativeTail: 'bad hands' }, { mods: { rim: false, grain: false, clean: false } }, 'base');
    expect(state().params.negativePrompt).toBe('bad hands');
    // A negative of the user’s own: the Style switches, the negative stays and is reported kept.
    useAppStore.setState({ params: { ...state().params, stylePrompt: 'ink lineart, rim lighting, no text', negativePrompt: 'my own words' } });
    expect(at().negativeMatched).toBe('none');
    const done = toggleStylePresetOnCanvas(preset, at(), { mods: { ...at().mods, rim: false } }, 'base');
    expect(done).toMatchObject({ style: true, negative: false, kept: ['negativePrompt'] });
    expect(state().params).toMatchObject({ stylePrompt: 'ink lineart, no text', negativePrompt: 'my own words' });
  });

  it('keeps a locked Style or negative of the base recipe, and has no locks in the separate inpaint recipe', async () => {
    await applyStylePresetToCanvas(moduled(), 'base', canvas);
    const applied = { ...state().params };
    useAppStore.setState({ settings: settings({ lockStylePrompt: true, stylePromptPresets: [moduled()] }) });
    const { preset, match } = live();
    const kept = toggleStylePresetOnCanvas(preset, match, { mods: { ...match.mods, rim: false } }, 'base');
    expect(kept).toMatchObject({ style: false, negative: true, kept: ['stylePrompt'] });
    expect(state().params.stylePrompt).toBe(applied.stylePrompt);
    expect(setSetting.mock.calls.map(([key]) => key)).not.toContain('savedStylePrompt');
    useAppStore.setState({ params: applied, settings: settings({ lockStylePrompt: true, lockNegativePrompt: true }) });
    expect(toggleStylePresetOnCanvas(preset, match, { mods: { ...match.mods, rim: false } }, 'base')).toMatchObject({ kept: ['stylePrompt', 'negativePrompt'], step: null });
    expect(state().params).toEqual(applied);
    useAppStore.setState({ inpaintRecipe: { ...applied } });
    const inpaint = toggleStylePresetOnCanvas(preset, live('inpaint').match, { mods: { ...match.mods, rim: false } }, 'inpaint');
    expect(inpaint).toMatchObject({ style: true, negative: true, kept: [] });
    expect(state().inpaintRecipe).toMatchObject({ stylePrompt: 'ink lineart, no text', negativePrompt: '3d, jpeg artifacts, text' });
    expect(state().params).toEqual(applied);
    expect(undoStep(inpaint.step!, zh)).toBe(true);
    expect(state().inpaintRecipe).toMatchObject({ stylePrompt: applied.stylePrompt, negativePrompt: applied.negativePrompt });
  });

  it('takes the character prefix of the preset in use off when switching presets, whatever its modules', async () => {
    useAppStore.setState({ settings: settings({ stylePromptPresets: [moduled()] }) });
    await applyStylePresetToCanvas(moduled(), 'base', canvas);
    expect(state().charCaptions[0].prompt).toBe('brush, adult archer');
    const { preset, match } = live();
    toggleStylePresetOnCanvas(preset, match, { mods: { rim: false, grain: true, clean: false }, allowText: true }, 'base');
    await applyStylePresetToCanvas({ prompt: 'watercolor', characterStylePrompt: 'soft' }, 'base', canvas);
    expect(state().charCaptions[0].prompt).toBe('soft, adult archer');
  });

  it('shows the switches under the Style and in the picker, keeps the pill with a count, and offers the defaults back', async () => {
    useAppStore.setState({ settings: settings({ stylePromptPresets: [moduled()] }) });
    await applyStylePresetToCanvas(moduled(), 'base', canvas);
    const html = () => renderToStaticMarkup(<StyleSection />);
    let section = html();
    expect(section).toContain('data-testid="cv-style-modules"');
    expect(section).toMatch(/aria-pressed="true"[^>]*data-testid="cv-style-modules-rim"/);
    expect(section).toMatch(/aria-pressed="false"[^>]*data-testid="cv-style-modules-grain"/);
    expect(section).toMatch(/aria-pressed="false"[^>]*data-testid="cv-style-modules-text"/);
    expect(section).toContain('title="Rim · rim\n风格: rim lighting\n负面: flat lighting"');
    expect(section).not.toContain('cv-style-modules-reset');
    expect(text(section)).toContain('Ink 2/3');
    const { preset, match } = live();
    toggleStylePresetOnCanvas(preset, match, { mods: { ...match.mods, rim: false } }, 'base');
    section = html();
    expect(section).toMatch(/aria-pressed="false"[^>]*data-testid="cv-style-modules-rim"/);
    expect(section).toContain('data-testid="cv-style-modules-reset"');
    expect(text(section)).toContain('Ink 1/3');
    const picker = renderToStaticMarkup(<StylePresetPicker open anchor={{ current: null }} onClose={() => {}} />);
    expect(picker).toContain('data-testid="cv-style-pop-modules"');
    expect(picker).toMatch(/class="cv-pop-item is-on"/);
    expect(text(picker)).toContain(zh('cv.style.mods'));
    // A Style that is no preset's: no pill, no switches.
    useAppStore.setState({ params: { ...state().params, stylePrompt: 'watercolor' } });
    expect(html()).not.toContain('cv-style-modules');
    useAppStore.setState({ params: { ...state().params, stylePrompt: 'ink lineart, rim lighting, no text' }, settings: settings({ language: 'en-US', stylePromptPresets: [moduled()] }) });
    // The tag chips gloss tags in Chinese whatever the language; the switches and the pill have none.
    const english = html();
    expect(english.match(/data-testid="cv-style-pill".*?<\/button>/s)![0].match(CJK)).toBeNull();
    expect(english.match(/<div class="cv-mods".*?<\/div>/s)![0].match(CJK)).toBeNull();
    expect(english).toContain('Allow text');
    for (const key of ['cv.style.mods', 'cv.style.mods.of', 'cv.style.mod.on', 'cv.style.mod.text', 'cv.style.mod.reset', 'cv.style.mod.nothing', 'cv.style.hasModules'] as const) expect(CJK.test(en(key)), key).toBe(false);
  });
});

describe('the parameter strip and its desk', () => {
  const strip = (mode: 't2i' | 'i2i' | 'inpaint', open = false) => renderToStaticMarkup(<ParamStrip mode={mode} open={open} setOpen={vi.fn()} />);
  const chip = (html: string, key: string) => html.match(new RegExp(`<button[^>]*data-testid="cv-strip-${key}"[^>]*>(.*?)</button>`))!;

  it('shows four compact buttons in order — model and effort, size, sampling, seed — with the seed switch', () => {
    const html = strip('t2i');
    expect(html).toMatch(/cv-strip-model.*cv-strip-size.*cv-strip-sampling.*cv-strip-seed".*cv-strip-seed-mode/s);
    expect(text(chip(html, 'model')[1])).toBe('V5 Full · 动漫 · Medium');
    expect(text(chip(html, 'size')[1]).trim()).toBe('1216×832');
    expect(text(chip(html, 'sampling')[1]).trim()).toBe('14 步 · CFG 8.5'); // Medium runs 14 steps
    expect(text(chip(html, 'seed')[1]).trim()).toBe('#4242');
    expect(chip(html, 'size')[0]).toContain(`aria-label="${zh('cv.params.chip', { part: '尺寸', value: '1216×832' })}"`);
    for (const key of ['model', 'size', 'sampling', 'seed']) expect(chip(html, key)[0]).toContain('aria-expanded="false"');
    expect(html).toMatch(/data-testid="cv-strip-seed-mode"[^>]*aria-pressed="true"/);
    expect(html).not.toContain('data-testid="cv-param-desk"');
    useAppStore.setState({ params: { ...worked, seedMode: 'random', effort: undefined } });
    const random = strip('t2i');
    expect(text(chip(random, 'seed')[1]).trim()).toBe('Seed 随机');
    expect(text(chip(random, 'model')[1])).toBe('V5 Full · 动漫 · High');
    expect(random).toMatch(/data-testid="cv-strip-seed-mode"[^>]*aria-pressed="false"/);
  });

  it('reads the separate inpaint recipe and the source size in Inpaint, in English without Chinese', () => {
    useAppStore.setState({ settings: settings({ language: 'en-US' }), inpaintRecipe: { ...worked, seed: 77, steps: 30, effort: undefined }, inpaintModel: 'nai-diffusion-4-5-full-inpainting',
      workbenchImage: { filePath: 'f.png', fileUrl: 'local-media://f.png', width: 1024, height: 1536 } as never });
    const html = strip('inpaint', true);
    expect(text(chip(html, 'size')[1]).trim()).toBe('1024×1536');
    expect(text(chip(html, 'sampling')[1]).trim()).toBe('30 steps · CFG 8.5');
    expect(text(chip(html, 'seed')[1]).trim()).toBe('#77');
    expect(text(chip(html, 'model')[1])).not.toContain('Anime');
    expect(text(html).match(CJK)).toBeNull();
  });

  it('opens a compact desk with the four views as tabs, everything shown by default', () => {
    const html = strip('t2i', true);
    expect(html).toMatch(/data-testid="cv-param-desk".*role="tablist".*cv-param-close.*role="tabpanel".*data-testid="cv-param-strip"/s);
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(text(html)).toMatch(/画幅 采样 模型与输出 全部/);
    expect(html).toMatch(/aria-selected="true"[^>]*>全部</);
    for (const id of ['cv-model-select', 'cv-size-832x1216', 'cv-steps', 'cv-seed', 'cv-output', 'cv-reset-params']) expect(html).toContain(`data-testid="${id}"`);
    for (const key of ['model', 'size', 'sampling', 'seed']) expect(chip(html, key)[0]).toContain('aria-controls="cv-param-desk"');
    expect(strip('inpaint', true)).toMatch(/aria-selected="false"[^>]*>模型</);
  });

  it('splits the settings by view: size, sampling (with the seed), model and output', () => {
    const view = (name: 'size' | 'sampling' | 'model', mode: 't2i' | 'i2i' | 'inpaint' = 't2i') => renderToStaticMarkup(<DeskBody mode={mode} view={name} />);
    const size = view('size'), sampling = view('sampling'), model = view('model');
    expect(size).toContain('data-testid="cv-size-832x1216"');
    for (const id of ['cv-steps', 'cv-seed', 'cv-model-select', 'cv-output', 'cv-reset-params']) expect(size).not.toContain(`data-testid="${id}"`);
    for (const id of ['cv-steps', 'cv-cfg', 'cv-sampler', 'cv-seed', 'cv-reset-params']) expect(sampling).toContain(`data-testid="${id}"`);
    expect(sampling).not.toContain('data-testid="cv-size-832x1216"');
    expect(model).toContain('data-testid="cv-model-select"');
    expect(model).toContain('data-testid="cv-output"');
    expect(model).not.toContain('data-testid="cv-params"');
    expect(view('model', 'inpaint')).not.toContain('data-testid="cv-output"');
  });

  it('opens at the pressed button, switches between them, and closes from the one that opened it; the seed opens sampling', () => {
    expect(pressStrip(false, 'all', 'size')).toEqual({ open: true, target: 'size' });
    expect(pressStrip(true, 'size', 'sampling')).toEqual({ open: true, target: 'sampling' });
    expect(pressStrip(true, 'sampling', 'sampling')).toEqual({ open: false, target: 'sampling' });
    expect(pressStrip(true, 'sampling', 'seed')).toEqual({ open: true, target: 'seed' });
    expect(pressStrip(true, 'seed', 'seed')).toEqual({ open: false, target: 'seed' });
    expect(pressStrip(false, 'seed', 'seed')).toEqual({ open: true, target: 'seed' });
    expect(deskViewOf('seed')).toBe('sampling');
    expect(deskViewOf('model')).toBe('model');
  });

  it('fixes and frees the seed in one click, keeping its value, in the recipe the strip shows', () => {
    toggleStripSeed('base');
    expect(state().params).toMatchObject({ seedMode: 'random', seed: 4242 });
    toggleStripSeed('base');
    expect(state().params).toMatchObject({ seedMode: 'fixed', seed: 4242 });
    // Before any image there is no seed to keep: a fresh one is drawn.
    useAppStore.setState({ params: { ...worked, seedMode: 'random', seed: 0 } });
    toggleStripSeed('base');
    expect(state().params.seedMode).toBe('fixed');
    expect(state().params.seed).toBeGreaterThan(0);
    useAppStore.setState({ inpaintRecipe: { ...worked, seed: 5 } });
    toggleStripSeed('inpaint');
    expect(state().inpaintRecipe).toMatchObject({ seedMode: 'random', seed: 5 });
    expect(state().params.seedMode).toBe('fixed');
  });

  it('lays the desk out in the footer flow with a bounded height and keeps room to write above it', () => {
    const css = readFileSync(path.resolve(__dirname, 'canvas.css'), 'utf8');
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
    const desk = rule('.cv-param-desk');
    expect(desk).not.toMatch(/position:\s*absolute/);
    expect(desk).toMatch(/flex: 0 1 clamp\(180px, [^,]+, 250px\)/);
    expect(rule('.cv-leaf:has(> .cv-param-desk) > .cv-scroll')).toContain('min-height: 200px');
    expect(rule('.cv-pchip[aria-expanded=true]')).toContain('var(--ui-accent-text)');
    expect(rule('.cv-pchip')).toContain('var(--ui-r-control)');
    expect(rule('.cv-pchip')).toContain('text-overflow: ellipsis');
    // The desk identifies focus inside controls that own the arrow keys.
    expect(strip('t2i', true)).toContain('class="cv-param-desk"');
  });
});

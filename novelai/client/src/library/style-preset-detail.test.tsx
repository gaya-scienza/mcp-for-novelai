import { afterEach, describe, expect, it, vi } from 'vitest';
// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});

import { renderToStaticMarkup } from 'react-dom/server';
import { assetQueryClient } from '../asset-library/query';
import type { AssetDetail, AssetItem } from '../asset-library/types';
import { useAppStore } from '../store';
import { uiText } from '../ui/i18n';
import { StylePresetFields, StylePresetView, stylePresetDraftError, stylePresetDraftModules, stylePresetDraftOf, stylePresetDraftParams, stylePresetPatch } from './StylePresetDetail';
import { saveEdit } from './MaterialDetail';

// A Style preset in the library (issue #1): the structured fields shown, edited and saved, and a preset made from an
// imported image. Pure functions and server-rendered markup; the host side is electron/asset-library-style-presets.test.ts.
afterEach(() => { assetQueryClient.clear(); useAppStore.setState({ settings: null as never }); });
const setLanguage = (language: 'zh-CN' | 'en-US') => useAppStore.setState({ settings: { language } as never });
const t = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('zh', key, params);
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
/** Markup as read: the prompt texts are PromptReadout runs, read here as their text. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, '');
const stored = {
  id: 'ink', name: 'Ink', prompt: 'ink lineart, flat color', group: 'Line', createdAt: '2026-11-25T00:00:00.000Z',
  artists: [{ name: 'artist:alpha', weight: 1, enabled: true }, { name: 'artist:beta', weight: 1.3, enabled: true }, { name: 'artist:off', weight: 1, enabled: false }],
  negativePrompt: '3d, photo', textNegativePrompt: 'text, speech bubble',
  params: { model: 'nai-diffusion-5-full', steps: 28, cfgScale: 5, sampler: 'k_euler_ancestral', noiseSchedule: 'karras', ucPreset: 0, qualityPreset: 'standard' }, notes: 'One character: Base only.',
  previewImages: [{ id: 's1', name: 'bench.png', filePath: '/data/style-prompt-previews/ink/s1.png', fileUrl: 'stale://s1', createdAt: '2026-11-25T00:00:00.000Z', label: '单人' }, { id: 's2', name: 'ref.png', filePath: '/data/style-prompt-previews/ink/s2.png', fileUrl: 'stale://s2', createdAt: '2026-11-25T00:00:00.000Z' }],
};
const item = (payload: Record<string, unknown> = stored, patch: Partial<AssetItem> = {}) => ({ kind: 'style_preset', id: 'ink', revision: 4, name: 'Ink', archived: false, payload, ...patch } as AssetItem);
const detail = (payload: Record<string, unknown> = stored): AssetDetail => ({ item: item(payload), assets: [{ id: 'a1', role: 'preview:0', fileUrl: 'served://s1' }, { id: 'a2', role: 'preview:1', fileUrl: 'served://s2' }], links: [] });
const api = { assetLibrary: vi.fn(async () => ({})) };

describe('the edit draft of a Style preset', () => {
  it('reads the stored fields, numbers as the text being typed, and writes back only what changed', () => {
    const draft = stylePresetDraftOf(stored);
    expect(draft).toEqual({ artists: stored.artists, modules: [], textStylePrompt: '', characterStylePrompt: '', negativePrompt: '3d, photo', textNegativePrompt: 'text, speech bubble', params: { model: 'nai-diffusion-5-full', steps: '28', cfgScale: '5', sampler: 'k_euler_ancestral', noiseSchedule: 'karras', ucPreset: 0, qualityPreset: 'standard' } });
    expect(stylePresetPatch(draft, stored)).toEqual({});
    expect(stylePresetDraftParams(draft)).toEqual(stored.params);
    // One artist switched off, one setting cleared, one changed: each changed field as a whole value.
    const edited = { ...draft, artists: draft.artists.map((artist, index) => index === 1 ? { ...artist, enabled: false } : artist), params: { ...draft.params, steps: ' 23 ', sampler: '' }, textNegativePrompt: '' };
    expect(stylePresetPatch(edited, stored)).toEqual({ artists: [stored.artists[0], { ...stored.artists[1], enabled: false }, stored.artists[2]], textNegativePrompt: '',
      params: { model: 'nai-diffusion-5-full', steps: 23, cfgScale: 5, noiseSchedule: 'karras', ucPreset: 0, qualityPreset: 'standard' } });
    // A preset from before the structured fields keeps its plain shape when nothing of them is filled in.
    const plain = { id: 'old', name: 'Old', prompt: 'watercolor', group: '', createdAt: stored.createdAt };
    expect(stylePresetDraftOf(plain)).toEqual({ artists: [], modules: [], textStylePrompt: '', characterStylePrompt: '', negativePrompt: '', textNegativePrompt: '', params: {} });
    expect(stylePresetPatch(stylePresetDraftOf(plain), plain)).toEqual({});
    expect(stylePresetPatch({ ...stylePresetDraftOf(plain), negativePrompt: 'blurry' }, plain)).toEqual({ negativePrompt: 'blurry' });
    expect(stylePresetPatch({ ...stylePresetDraftOf(plain), textStylePrompt: 'no text', characterStylePrompt: 'chibi' }, plain)).toEqual({ textStylePrompt: 'no text', characterStylePrompt: 'chibi' });
    const withTexts = { ...plain, textStylePrompt: 'no text', characterStylePrompt: 'chibi' };
    expect(stylePresetDraftOf(withTexts)).toMatchObject({ textStylePrompt: 'no text', characterStylePrompt: 'chibi' });
    expect(stylePresetPatch({ ...stylePresetDraftOf(withTexts), characterStylePrompt: '' }, withTexts)).toEqual({ characterStylePrompt: '' });
  });
  it('reads, normalizes and writes back the modules: an old preset never gets an empty list, an emptied one does', () => {
    const moduled = { ...stored, modules: [{ id: 'rim', name: '轮廓光', prompt: 'rim lighting ', negativePrompt: 'flat lighting' }, { id: 'grain', enabled: false, prompt: 'film grain' }] };
    const draft = stylePresetDraftOf(moduled);
    expect(draft.modules).toEqual([
      { id: 'rim', name: '轮廓光', enabled: true, prompt: 'rim lighting ', negativePrompt: 'flat lighting' },
      { id: 'grain', name: '', enabled: false, prompt: 'film grain', negativePrompt: '' },
    ]);
    // Read as stored (a trailing blank, no name, no enabled): nothing to write.
    expect(stylePresetPatch(draft, moduled)).toEqual({});
    expect(stylePresetDraftModules(draft)).toEqual([{ id: 'rim', name: '轮廓光', enabled: true, prompt: 'rim lighting', negativePrompt: 'flat lighting' }, { id: 'grain', enabled: false, prompt: 'film grain' }]);
    // Reordered and one switched on by default: the whole list, normalized.
    const reordered = { ...draft, modules: [{ ...draft.modules[1], enabled: true, name: ' Grain ' }, draft.modules[0]] };
    expect(stylePresetPatch(reordered, moduled)).toEqual({ modules: [{ id: 'grain', name: 'Grain', enabled: true, prompt: 'film grain' }, { id: 'rim', name: '轮廓光', enabled: true, prompt: 'rim lighting', negativePrompt: 'flat lighting' }] });
    // Every module removed: written as an empty list. A preset that never had modules gets none.
    expect(stylePresetPatch({ ...draft, modules: [] }, moduled)).toEqual({ modules: [] });
    expect(stylePresetPatch(stylePresetDraftOf(stored), stored)).toEqual({});
    expect(stylePresetPatch({ ...stylePresetDraftOf(stored), modules: [{ id: ' rim ', name: '', enabled: true, prompt: 'rim lighting', negativePrompt: ' ' }] }, stored)).toEqual({ modules: [{ id: 'rim', enabled: true, prompt: 'rim lighting' }] });
  });
  it('names the first thing that cannot be saved', () => {
    const draft = stylePresetDraftOf(stored);
    expect(stylePresetDraftError(draft, t)).toBe('');
    expect(stylePresetDraftError({ ...draft, artists: [{ name: ' ', weight: 1, enabled: true }] }, t)).toBe('画师名称不能为空');
    expect(stylePresetDraftError({ ...draft, artists: [{ name: 'artist:a', weight: Number.NaN, enabled: true }] }, t)).toBe('画师权重要是数字');
    for (const [params, message] of [[{ steps: '0' }, '步数要是 1–50 的整数'], [{ steps: '27.5' }, '步数要是 1–50 的整数'], [{ steps: 'x' }, '步数要是 1–50 的整数'], [{ cfgScale: '11' }, '引导要在 0–10 之间'], [{ cfgRescale: '-0.1' }, '引导缩放要在 0–1 之间']] as const)
      expect(stylePresetDraftError({ ...draft, params }, t), JSON.stringify(params)).toBe(message);
    expect(stylePresetDraftError({ ...draft, params: { steps: '', cfgScale: ' ' } }, t)).toBe('');
    const mod = (id: string) => ({ id, name: '', enabled: true, prompt: 'x', negativePrompt: '' });
    expect(stylePresetDraftError({ ...draft, modules: [mod('rim'), mod('film-grain'), mod('光')] }, t)).toBe('');
    expect(stylePresetDraftError({ ...draft, modules: [mod('  ')] }, t)).toBe('模块 ID 不能为空');
    for (const id of ['rim light', 'a,b', '-rim', '+rim', 'x'.repeat(65)]) expect(stylePresetDraftError({ ...draft, modules: [mod(id)] }, t), id).toContain(`模块 ID「${id}」不能含空格或逗号`);
    expect(stylePresetDraftError({ ...draft, modules: [mod('rim'), mod(' rim ')] }, t)).toBe('模块 ID「rim」重复了');
  });
  it('saves through one update of the preset: name, group, the rest of the Style and the changed structured fields', async () => {
    const calls: Array<Record<string, unknown>> = [], library = { assetLibrary: async (args: Record<string, unknown>) => { calls.push(args); return {}; } };
    const base = { name: 'Ink', group: 'Line', notes: stored.notes, text: '', source: 'danbooru', target: 'base', prompt: stored.prompt, components: [], strength: 1, infoExtracted: 1, fidelity: 1, style: stylePresetDraftOf(stored) } as never as Parameters<typeof saveEdit>[2];
    await saveEdit(library, item(), base);
    await saveEdit(library, item(), { ...base, notes: 'Two characters: character boxes.', prompt: 'ink', style: { ...base.style, negativePrompt: '3d' } });
    expect(calls.map(call => call.patch)).toEqual([{ name: 'Ink', group: 'Line', prompt: stored.prompt }, { name: 'Ink', group: 'Line', prompt: 'ink', notes: 'Two characters: character boxes.', negativePrompt: '3d' }]);
    expect(calls[0]).toMatchObject({ action: 'mutate', command: 'update', items: [{ kind: 'style_preset', id: 'ink', expectedRevision: 4 }] });
  });
});

describe('the Style preset in the drawer (SSR)', () => {
  it('shows the Style as it is applied, the artists with the ones that are off, both negative texts, the settings and the labelled samples', () => {
    setLanguage('zh-CN');
    const html = renderToStaticMarkup(<StylePresetView api={api} detail={detail()} />), read = textOf(html);
    // Every prompt text is a PromptReadout (the canvas's reading), its text whole.
    expect(html).toContain('ui-prompt-readout__tag">1.3::artist:beta::<');
    for (const part of ['套用后的 Style', 'artist:alpha, 1.3::artist:beta::, ink lineart, flat color', '画师', '2/3', 'artist:off', '停用', '配套负面提示词', '3d, photo', '禁文字负面词', 'text, speech bubble', '推荐参数', '步数', '28', 'Euler Ancestral', '样张', '2/6', '单人', '加说明', '从画廊添加', '导入本地图片']) expect(read, part).toContain(part);
    // The pictures come from this read's URLs, not from the saved ones of an earlier run.
    expect(html).toContain('src="served://s1"'); expect(html).not.toContain('stale://');
    // A preset with only its prompt: the Style and the (empty) samples, no empty sections.
    const plain = renderToStaticMarkup(<StylePresetView api={api} detail={{ item: item({ id: 'old', name: 'Old', prompt: 'watercolor', group: '', createdAt: stored.createdAt }), assets: [], links: [] }} />);
    expect(plain).toContain('watercolor'); expect(plain).toContain('还没有样张');
    // No samples: no 0/6 count beside the title.
    expect(textOf(plain)).not.toMatch(/\d\/6/);
    for (const absent of ['画师', '配套负面提示词', '禁文字负面词', '推荐参数']) expect(plain, absent).not.toContain(absent);
    // Six samples: no more can be added from the library; an archived preset is only shown.
    const six = { ...stored, previewImages: Array.from({ length: 6 }, (_, index) => ({ ...stored.previewImages[0], id: `s${index}` })) };
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={detail(six)} />)).toMatch(/<button[^>]*disabled=""[^>]*data-testid="style-preset-add-sample"|data-testid="style-preset-add-sample"[^>]*disabled=""/);
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={{ ...detail(), item: item(stored, { archived: true }) }} />)).not.toContain('从画廊添加');
  });
  it('shows and edits the text-suppressing Style tags at the end of the applied Style and the first-character prefix', () => {
    setLanguage('zh-CN');
    const texted = { ...stored, textStylePrompt: 'no text', characterStylePrompt: 'chibi' };
    const view = renderToStaticMarkup(<StylePresetView api={api} detail={detail(texted)} />);
    for (const part of ['无字控制词', 'artist:alpha, 1.3::artist:beta::, ink lineart, flat color, no text', '第一角色画风前缀', 'chibi']) expect(textOf(view), part).toContain(part);
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={detail()} />)).not.toContain('第一角色画风前缀');
    const form = renderToStaticMarkup(<StylePresetFields draft={{ ...stylePresetDraftOf(texted), artists: [] }} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />);
    for (const part of ['无字控制词', '>no text<', 'ink, no text', '第一角色画风前缀', '>chibi<']) expect(form, part).toContain(part);
    setLanguage('en-US');
    expect(renderToStaticMarkup(<StylePresetFields draft={stylePresetDraftOf(texted)} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />).match(CJK)).toBeNull();
  });
  it('shows the modules with their defaults and edits them in order; the applied Style takes the ones on by default', () => {
    const moduled = { ...stored, textStylePrompt: 'no text', modules: [{ id: 'rim', name: '轮廓光', prompt: 'rim lighting', negativePrompt: 'flat lighting' }, { id: 'grain', enabled: false, prompt: 'film grain' }] };
    setLanguage('zh-CN');
    const view = renderToStaticMarkup(<StylePresetView api={api} detail={detail(moduled)} />), read = textOf(view);
    expect(view).toContain('data-testid="style-preset-module-list"');
    for (const part of ['模块开关', '1/2', '轮廓光', 'rim', 'rim lighting', 'flat lighting', 'grain', '默认关', 'film grain', 'artist:alpha, 1.3::artist:beta::, ink lineart, flat color, rim lighting, no text']) expect(read, part).toContain(part);
    expect(read).not.toContain('flat color, rim lighting, film grain');
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={detail()} />)).not.toContain('模块开关');
    const form = renderToStaticMarkup(<StylePresetFields draft={stylePresetDraftOf(moduled)} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />);
    expect(form).toContain('data-testid="style-preset-modules"');
    for (const part of ['默认开启模块 1', 'value="rim"', 'value="轮廓光"', 'value="rim lighting"', 'value="flat lighting"', '上移模块 2', '下移模块 1', '移除模块 2', '添加模块', 'placeholder="rim"', 'artist:alpha, 1.3::artist:beta::, ink, rim lighting, no text']) expect(form, part).toContain(part);
    // The first cannot move up, the last cannot move down.
    expect(form).toMatch(/<button[^>]*disabled=""[^>]*aria-label="上移模块 1"|aria-label="上移模块 1"[^>]*disabled=""/);
    expect(form).toMatch(/<button[^>]*disabled=""[^>]*aria-label="下移模块 2"|aria-label="下移模块 2"[^>]*disabled=""/);
    // A form without modules still offers to add one; at the limit it cannot.
    expect(renderToStaticMarkup(<StylePresetFields draft={stylePresetDraftOf(stored)} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />)).toContain('添加模块');
    const full = { ...stylePresetDraftOf(stored), modules: Array.from({ length: 64 }, (_, index) => ({ id: `m${index}`, name: '', enabled: true, prompt: '', negativePrompt: '' })) };
    expect(renderToStaticMarkup(<StylePresetFields draft={full} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />)).toMatch(/disabled=""[^>]*>(<[^>]+>)*添加模块/);
    setLanguage('en-US');
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={detail({ ...moduled, modules: [{ id: 'rim', name: 'Rim', prompt: 'rim lighting' }], previewImages: [] })} />).match(CJK)).toBeNull();
    expect(renderToStaticMarkup(<StylePresetFields draft={stylePresetDraftOf({ ...moduled, modules: [{ id: 'rim', prompt: 'rim lighting' }] })} prompt="ink" onChange={() => undefined} onPrompt={() => undefined} />).match(CJK)).toBeNull();
  });
  it('edits the artists, the rest of the Style with the applied text, the negatives and the settings; English has no Chinese', () => {
    setLanguage('zh-CN');
    const fields = (language: 'zh-CN' | 'en-US') => { setLanguage(language); return renderToStaticMarkup(<StylePresetFields draft={stylePresetDraftOf(stored)} prompt={stored.prompt} onChange={() => undefined} onPrompt={() => undefined} />); };
    const zh = fields('zh-CN');
    for (const part of ['启用画师 1', 'value="artist:beta"', 'value="1.3"', '移除画师 3', '添加画师', '从下面的文本里提取画师', '其余 Style 文本', 'artist:alpha, 1.3::artist:beta::, ink lineart, flat color', '把上面的禁文字词分到这里', '推荐参数', '不指定', 'value="28"']) expect(zh, part).toContain(part);
    const en = fields('en-US');
    for (const part of ['Use artist 1', 'Add artist', 'Rest of the Style', 'Style as applied', 'Text-suppressing negative', 'Recommended settings', 'Not set']) expect(en, part).toContain(part);
    expect(en.match(CJK)).toBeNull();
    setLanguage('en-US');
    expect(renderToStaticMarkup(<StylePresetView api={api} detail={detail({ ...stored, previewImages: [] })} />).match(CJK)).toBeNull();
  });
});

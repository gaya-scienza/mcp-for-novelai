import { describe, expect, it } from 'vitest';
import { artistPromptText, characterStylePrefixed, findActiveStylePreset, stylePresetAppliedStyle, stylePresetApplication, joinPromptParts, splitArtists, splitTextNegative, stylePresetHas, stylePresetNegativeText, stylePresetParamsPatch, stylePresetStyleText } from './style-preset';

// The window's side of a Style preset's rules (issue #1). The server's tests compare these functions with its own
// (novelai/tests/style-preset.test.mjs), so the canvas and prepare_recipe stylePresetId write the same text.
const preset = {
  prompt: ' ink lineart, flat color, ',
  artists: [{ name: 'artist:alpha', weight: 1, enabled: true }, { name: 'artist:beta', weight: 1.3, enabled: true }, { name: 'artist:gamma', weight: -1.5, enabled: true }, { name: 'artist:off', weight: 1, enabled: false }],
  negativePrompt: '3d, photo', textNegativePrompt: 'text, speech bubble',
  params: { model: 'nai-diffusion-5-full' as const, steps: 28, cfgScale: 5, sampler: 'k_euler_ancestral' as const, noiseSchedule: 'karras', ucPreset: 0 as const, qualityPreset: 'standard' as const },
};

describe('a Style preset as prompt text and settings', () => {
  it('writes the text-suppressing Style tags last and leaves them out with the text negative when text is allowed', () => {
    const texted = { ...preset, textStylePrompt: ' no text, ', characterStylePrompt: 'chibi' };
    expect(stylePresetAppliedStyle(texted)).toBe('artist:alpha, 1.3::artist:beta::, -1.5::artist:gamma::, ink lineart, flat color, no text');
    expect(stylePresetStyleText(texted)).toBe(stylePresetStyleText(preset));
    expect(stylePresetApplication(texted)).toMatchObject({ stylePrompt: 'artist:alpha, 1.3::artist:beta::, -1.5::artist:gamma::, ink lineart, flat color, no text', negativePrompt: '3d, photo, text, speech bubble' });
    expect(stylePresetApplication(texted, { allowText: true })).toMatchObject({ stylePrompt: 'artist:alpha, 1.3::artist:beta::, -1.5::artist:gamma::, ink lineart, flat color', negativePrompt: '3d, photo' });
    expect(stylePresetAppliedStyle({ prompt: '', textStylePrompt: 'no text' }, true)).toBe('');
    expect(stylePresetHas(texted)).toMatchObject({ textStyle: true, character: true });
  });
  it('puts the character prefix first once, at comma boundaries, and swaps the previous preset\'s prefix', () => {
    expect(characterStylePrefixed('1girl, red hair, ', ' chibi, sketch ')).toBe('chibi, sketch, 1girl, red hair, ');
    // Already there as whole parts (anywhere): unchanged; a part that only contains the words is not the prefix.
    expect(characterStylePrefixed('chibi, sketch, 1girl', 'chibi, sketch')).toBe('chibi, sketch, 1girl');
    expect(characterStylePrefixed('1girl, chibi,sketch', 'chibi, sketch')).toBe('1girl, chibi,sketch');
    expect(characterStylePrefixed('chibi girl, 1girl', 'chibi')).toBe('chibi, chibi girl, 1girl');
    expect(characterStylePrefixed('1girl', '')).toBe('1girl');
    // Switching: the earlier preset's leading prefix is taken off, not stacked; a prefix not at the start stays.
    expect(characterStylePrefixed('chibi, 1girl, ', 'sketch', ['chibi'])).toBe('sketch, 1girl, ');
    expect(characterStylePrefixed('chibi, 1girl', '', [undefined, 'chibi'])).toBe('1girl');
    expect(characterStylePrefixed('1girl, chibi', 'sketch', ['chibi'])).toBe('sketch, 1girl, chibi');
    expect(characterStylePrefixed('chibi, sketch, 1girl', 'chibi', ['chibi, sketch'])).toBe('chibi, 1girl');
    expect(characterStylePrefixed('chibi', 'sketch', ['chibi'])).toBe('sketch');
    // A comma inside braces or a weighted group does not split (as the server reads prompts).
    expect(characterStylePrefixed('{chibi, sketch}, 1girl', '{chibi, sketch}')).toBe('{chibi, sketch}, 1girl');
    expect(characterStylePrefixed('1.2::chibi, sketch::, 1girl', 'flat', ['1.2::chibi, sketch::'])).toBe('flat, 1girl');
    expect(characterStylePrefixed('2::1girl, 1.5::chibi::, sketch::, x', 'chibi, sketch')).toBe('chibi, sketch, 2::1girl, 1.5::chibi::, sketch::, x');
    // Applying the same preset again changes nothing.
    expect(characterStylePrefixed('chibi, 1girl', 'chibi', ['chibi'])).toBe('chibi, 1girl');
  });
  it('writes the enabled artists before the prompt, and the text negative only when text is not allowed', () => {
    expect(stylePresetStyleText(preset)).toBe('artist:alpha, 1.3::artist:beta::, -1.5::artist:gamma::, ink lineart, flat color');
    expect(stylePresetStyleText({ prompt: ' watercolor ' })).toBe('watercolor');
    expect(stylePresetNegativeText(preset)).toBe('3d, photo, text, speech bubble');
    expect(stylePresetNegativeText(preset, true)).toBe('3d, photo');
    expect(stylePresetNegativeText({ prompt: 'x' })).toBe('');
    expect([1, 0.8, 0, 1.00001, 0.1 + 0.2].map(weight => artistPromptText({ name: ' artist:a ', weight }))).toEqual(['artist:a', '0.8::artist:a::', '0::artist:a::', 'artist:a', '0.3::artist:a::']);
    expect(joinPromptParts(' a, ', '', undefined, ', b ,,')).toBe('a, b');
  });
  it('gives the recommended settings in the order they are applied, the model first, and says what a preset holds', () => {
    expect(Object.keys(stylePresetParamsPatch({ prompt: '', params: { qualityPreset: 'light', steps: 23, model: 'nai-diffusion-5-full' } }))).toEqual(['model', 'steps', 'qualityPreset']);
    expect(stylePresetParamsPatch({ prompt: '' })).toEqual({});
    expect(stylePresetHas(preset)).toEqual({ artists: 4, negative: true, textNegative: true, params: 7, textStyle: false, character: false, modules: 0 });
    expect(stylePresetHas({ prompt: 'ink', artists: [], negativePrompt: ' ', params: {} })).toEqual({ artists: 0, negative: false, textNegative: false, params: 0, textStyle: false, character: false, modules: 0 });
    // Only modules with a valid, unique id count.
    expect(stylePresetHas({ prompt: '', modules: [{ id: 'rim' }, { id: 'rim' }, { id: '-x' }, { id: 'a b' }, { id: 'grain', enabled: false }] }).modules).toBe(2);
  });
});

describe('a Style preset with modules', () => {
  const moduled = {
    prompt: 'ink lineart', artists: [{ name: 'artist:alpha', weight: 1, enabled: true }], negativePrompt: '3d',
    textStylePrompt: 'no text', textNegativePrompt: 'text, speech bubble',
    modules: [
      { id: 'rim', name: '轮廓光', prompt: 'rim lighting', negativePrompt: 'flat lighting' },
      { id: 'grain', name: 'Grain', enabled: false, prompt: 'film grain' },
      { id: 'clean', negativePrompt: 'jpeg artifacts' },
    ],
  };
  it('writes the modules that are on after the prompt and before the text-suppressing tags, each switchable over its default', () => {
    expect(stylePresetAppliedStyle(moduled)).toBe('artist:alpha, ink lineart, rim lighting, no text');
    expect(stylePresetNegativeText(moduled)).toBe('3d, flat lighting, jpeg artifacts, text, speech bubble');
    expect(stylePresetAppliedStyle(moduled, true, { rim: false, grain: true })).toBe('artist:alpha, ink lineart, film grain');
    expect(stylePresetNegativeText(moduled, true, { rim: false, grain: true })).toBe('3d, jpeg artifacts');
    expect(stylePresetApplication(moduled, { mods: { clean: false, rim: false } })).toEqual({ stylePrompt: 'artist:alpha, ink lineart, no text', negativePrompt: '3d, text, speech bubble', params: {} });
    // A preset whose only negative text is in a module that is off writes no negative prompt.
    expect(stylePresetApplication({ prompt: 'x', modules: [{ id: 'n', negativePrompt: 'blurry' }] }, { mods: { n: false } })).toEqual({ stylePrompt: 'x', params: {} });
    // Without mods (or null) every module takes its default, as the server applies a preset.
    expect(stylePresetApplication(moduled, { mods: null })).toEqual(stylePresetApplication(moduled));
  });
  it('finds the preset in use from the texts, with its switches, the exact negative first', () => {
    const plain = { prompt: 'ink lineart', artists: moduled.artists, negativePrompt: 'lowres' };
    const presets = [{ ...plain, id: 'plain' }, { ...moduled, id: 'moduled' }];
    // Rim off, grain on: still the moduled preset, read back with its switches.
    const style = stylePresetAppliedStyle(moduled, false, { rim: false, grain: true }), negative = stylePresetNegativeText(moduled, false, { rim: false, grain: true });
    expect(findActiveStylePreset(presets, style, negative)).toMatchObject({ preset: { id: 'moduled' }, match: { mods: { rim: false, grain: true, clean: true }, allowText: false, negativeMatched: 'exact' } });
    // Both match the bare Style (every module of the second off, text allowed): the one whose negative is exact wins.
    expect(findActiveStylePreset(presets, 'artist:alpha, ink lineart', '3d', true)).toMatchObject({ preset: { id: 'moduled' }, match: { negativeMatched: 'exact', allowText: true } });
    expect(findActiveStylePreset(presets, 'artist:alpha, ink lineart', 'lowres, bad hands')).toMatchObject({ preset: { id: 'plain' }, match: { negativeMatched: 'prefix', negativeTail: 'bad hands' } });
    expect(findActiveStylePreset(presets, 'artist:alpha, ink lineart', 'my own')?.preset.id).toBe('plain');
    expect(findActiveStylePreset(presets, 'watercolor', '3d')).toBeUndefined();
    expect(findActiveStylePreset(presets, '', '')).toBeUndefined();
    expect(findActiveStylePreset(undefined, style)).toBeUndefined();
  });
});

describe('a preset made from existing text', () => {
  it('reads the artists out of a style text and keeps the rest in its order', () => {
    expect(splitArtists('artist:alpha, 1.3::artist:beta::, ink lineart, -1.5::artist:gamma ::, flat color,  ')).toEqual({
      artists: [{ name: 'artist:alpha', weight: 1, enabled: true }, { name: 'artist:beta', weight: 1.3, enabled: true }, { name: 'artist:gamma', weight: -1.5, enabled: true }],
      prompt: 'ink lineart, flat color',
    });
    // A weighted group of several tags, a braced artist and plain tags stay text; written again with the artists it is the same style.
    const mixed = '1.2::artist:a, artist:b::, {artist:c}, year 2023, 0.8::soft lighting::';
    expect(splitArtists(mixed)).toEqual({ artists: [], prompt: mixed });
    const style = 'artist:alpha, 0.6::artist:beta::, watercolor, 1.2::soft light, bloom::';
    const split = splitArtists(style);
    expect(stylePresetStyleText(split)).toBe(style);
    expect(splitArtists('')).toEqual({ artists: [], prompt: '' });
  });
  it('holds the negative tags that keep writing out of the image apart from the rest', () => {
    expect(splitTextNegative('lowres, text, {speech bubble}, 3d, Speech_Bubble, 2::watermark::, bad hands, dialogue, signature')).toEqual({
      negativePrompt: 'lowres, 3d, bad hands', textNegativePrompt: 'text, {speech bubble}, Speech_Bubble, 2::watermark::, dialogue, signature',
    });
    expect(splitTextNegative('lowres, texture, text block art')).toEqual({ negativePrompt: 'lowres, texture, text block art', textNegativePrompt: '' });
    expect(splitTextNegative(' , ')).toEqual({ negativePrompt: '', textNegativePrompt: '' });
    // A group of several tags is one part and stays whole, nested weighted groups too.
    expect(splitTextNegative('{text, logo}, 1.2::text, 0.5::watermark::, lowres::, signature')).toEqual({ negativePrompt: '{text, logo}, 1.2::text, 0.5::watermark::, lowres::', textNegativePrompt: 'signature' });
  });
});

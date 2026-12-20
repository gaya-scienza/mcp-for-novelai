import test from 'node:test';
import assert from 'node:assert/strict';
import { STYLE_PRESET_PARAM_FIELDS, applyStylePreset, artistPromptText, containsPromptRun, joinPromptParts, topLevelPromptParts, readStylePreset, stylePresetStyleText } from '../src/style-preset.mjs';
import * as serverStyle from '../src/style-preset.mjs';
import * as sharedStyle from '../client/shared/prompt/style-preset-text.mjs';
import { BridgeError } from '../src/bridge-client.mjs';
import { validateContract, contractSchemas } from '../contracts/validate.mjs';

// A style preset written into a prepare_recipe call (issue #1): the pure text and field rules. The whole path through
// the real recipe service is in mcp-recipes-modes.test.mjs (search "stylePresetId").
const item = (payload, patch = {}) => ({ id: 'p', revision: 2, name: 'Preset', archived: false, payload: { id: 'p', name: 'Preset', prompt: '', group: '', createdAt: 'now', ...payload }, ...patch });

test('prompt parts are joined with ", " without the blanks and commas around each part; empty parts are left out', () => {
  assert.equal(joinPromptParts(' ink, lineart, ', '', undefined, ',  flat color ,,', '\n'), 'ink, lineart, flat color');
  assert.equal(joinPromptParts('only'), 'only');
  assert.equal(joinPromptParts('', '  ', ','), '');
  // Inside a part nothing is touched (a weighted group, line breaks, doubled commas).
  assert.equal(joinPromptParts('1.2::a, b::,\n c,, d', 'e'), '1.2::a, b::,\n c,, d, e');
});

test('an artist is written plain at weight 1 and as weight::name:: otherwise, negative weights included', () => {
  const text = weight => artistPromptText({ name: ' artist:someone ', weight, enabled: true });
  assert.deepEqual([1, 1.3, 0.8, -1.5, 0, 2, 1.00001, 0.1 + 0.2].map(text),
    ['artist:someone', '1.3::artist:someone::', '0.8::artist:someone::', '-1.5::artist:someone::', '0::artist:someone::', '2::artist:someone::', 'artist:someone', '0.3::artist:someone::']);
  // The style text: enabled artists in their order, then the prompt; an artist that is off, has no name or no finite weight is not written.
  assert.equal(stylePresetStyleText({ prompt: 'ink', artists: [{ name: 'artist:a', weight: 1, enabled: true }, { name: 'artist:b', weight: 1.2, enabled: false }, { name: ' ', weight: 1, enabled: true }, { name: 'artist:c', weight: null, enabled: true }, { name: 'artist:d', weight: 0.6, enabled: true }] }), 'artist:a, 0.6::artist:d::, ink');
  assert.equal(stylePresetStyleText({ prompt: ' watercolor ' }), 'watercolor', 'a preset from before the artist list is its prompt');
});

test('the preset is written into the call: its texts before the call\'s own, its settings only where the call has none, and the two preset fields removed', () => {
  const preset = item({ prompt: 'ink', negativePrompt: '3d', textNegativePrompt: 'text, speech bubble', params: { model: 'nai-diffusion-5-full', steps: 28, cfgScale: 5, cfgRescale: 0.2, sampler: 'k_euler', noiseSchedule: 'karras', ucPreset: 1, qualityPreset: 'light' } });
  const call = { mode: 't2i', stylePresetId: 'p', positivePrompt: '1girl', seed: null, width: 832, height: 1216 };
  const { args, applied } = applyStylePreset(call, preset);
  assert.deepEqual(args, { mode: 't2i', positivePrompt: '1girl', seed: null, width: 832, height: 1216, ...preset.payload.params, stylePrompt: 'ink', negativePrompt: '3d, text, speech bubble' });
  assert.deepEqual(applied, { id: 'p', revision: 2, name: 'Preset', stylePrompt: 'ink', negativePrompt: '3d, text, speech bubble', negative: { style: 'applied', text: 'applied' }, params: [...STYLE_PRESET_PARAM_FIELDS] });
  assert.deepEqual(Object.keys(preset.payload.params).sort(), [...STYLE_PRESET_PARAM_FIELDS].sort(), 'every recommended setting is one prepare_recipe takes');
  assert.deepEqual(call, { mode: 't2i', stylePresetId: 'p', positivePrompt: '1girl', seed: null, width: 832, height: 1216 }, 'the call itself is not changed');
  // The call's own values win (also a falsy one), its own texts come last, allowText leaves out only the text part.
  const own = applyStylePreset({ ...call, allowText: true, stylePrompt: ', sketch', negativePrompt: 'hat ', cfgRescale: 0, ucPreset: 0, steps: 23 }, preset);
  assert.deepEqual([own.args.stylePrompt, own.args.negativePrompt, own.args.cfgRescale, own.args.ucPreset, own.args.steps, own.args.model], ['ink, sketch', '3d, hat', 0, 0, 23, 'nai-diffusion-5-full']);
  assert.deepEqual([own.applied.yourStylePrompt, own.applied.negative, own.applied.overridden, own.applied.params], ['appended', { style: 'applied', text: 'skipped', yours: 'appended' }, ['steps', 'cfgRescale', 'ucPreset'], ['model', 'cfgScale', 'sampler', 'noiseSchedule', 'qualityPreset']]);
  assert.equal('allowText' in own.args || 'stylePresetId' in own.args, false);
  // allowText:false is the default; the prompts are never searched for speech bubbles.
  const bubbles = applyStylePreset({ ...call, allowText: false, positivePrompt: '1girl, speech bubble, Text: hello' }, preset);
  assert.equal(bubbles.args.negativePrompt, '3d, text, speech bubble');
  // A preset with nothing but its prompt, and one without any text at all.
  assert.deepEqual(applyStylePreset(call, item({ prompt: 'watercolor' })).applied, { id: 'p', revision: 2, name: 'Preset', stylePrompt: 'watercolor', negativePrompt: '', negative: { style: 'none', text: 'none' } });
  assert.deepEqual(applyStylePreset({ ...call, stylePrompt: 'mine' }, item({})).args.stylePrompt, 'mine');
  // Long notes are cut for the readback; an archived preset says so.
  const noted = applyStylePreset(call, item({ notes: 'n'.repeat(700) }, { archived: true })).applied;
  assert.deepEqual([noted.notes.length, noted.notes.endsWith('…'), noted.archived], [601, true, true]);
});

test('top-level parts: a comma inside a weighted group, braces, brackets or parentheses does not split, and joining with "," gives the text back', () => {
  for (const text of ['a, 1.2::b, c::, d', '{x, y}, [z, w], (u, v), e', 'n 0.8::p, q:: , r', '-1.5::artist:a::,\n s', 'unclosed 2::a, b', '', 'a::b, c'])
    assert.equal(topLevelPromptParts(text).join(','), text, text);
  assert.deepEqual(topLevelPromptParts('a, 1.2::b, c::, {d, e}, f').map(piece => piece.trim()), ['a', '1.2::b, c::', '{d, e}', 'f']);
  assert.deepEqual(topLevelPromptParts('a::b, c').map(piece => piece.trim()), ['a::b', 'c'], 'no number before "::": no group');
  // A weighted group inside a weighted group: the outer one ends at its own "::"; a number inside a tag closes, not opens.
  assert.deepEqual(topLevelPromptParts('2::a, 1.5::b::, c, {d, e}::, f, 1.2::year 2020::, g').map(piece => piece.trim()), ['2::a, 1.5::b::, c, {d, e}::', 'f', '1.2::year 2020::', 'g']);
  assert.deepEqual(topLevelPromptParts('1.2::artist:1000::, h').map(piece => piece.trim()), ['1.2::artist:1000::', 'h']);
  assert.deepEqual(topLevelPromptParts('{x, 1.2::y, z::}, 0.5::-1::p::, q::, r').map(piece => piece.trim()), ['{x, 1.2::y, z::}', '0.5::-1::p::, q::', 'r']);
  assert.equal(topLevelPromptParts('2::a, 1.5::b::, c').length, 1, 'an unclosed outer group runs to the end');
  // A run is found whole and at comma boundaries, anywhere in the text.
  assert.equal(containsPromptRun('1girl, flat color, ink, smile', 'flat color,ink'), true);
  assert.equal(containsPromptRun('1girl, flat colors, ink', 'flat color, ink'), false);
  assert.equal(containsPromptRun('1girl, ink, flat color', 'flat color, ink'), false, 'in its order');
  assert.equal(containsPromptRun('1.2::flat color, ink::, 1girl', 'flat color, ink'), false, 'not inside a weighted group');
});

test('the three text-suppression and character parts: textStylePrompt, characterStylePrompt (first character only, never created) and negativeRemove', () => {
  const preset = item({ prompt: 'ink', textStylePrompt: '-1::text::', characterStylePrompt: ' flat color, thick outline, ', negativePrompt: '3d, {photo, text}, 1.3::text, logo::, lowres,\n photo', textNegativePrompt: 'text, speech bubble' });
  const call = { mode: 't2i', stylePresetId: 'p', positivePrompt: '2girls', characters: [{ prompt: '1girl, red hair', useCoords: false }, { prompt: '1girl, blue hair', useCoords: false }] };
  const { args, applied } = applyStylePreset({ ...call, stylePrompt: 'sketch' }, preset);
  assert.equal(args.stylePrompt, 'ink, -1::text::, sketch', 'after the preset prompt, before the call\'s own');
  assert.deepEqual(args.characters, [{ prompt: 'flat color, thick outline, 1girl, red hair', useCoords: false }, call.characters[1]]);
  assert.equal(call.characters[0].prompt, '1girl, red hair', 'the call itself is not changed');
  assert.deepEqual([applied.textStyle, applied.characterStyle], ['applied', { prompt: 'flat color, thick outline', status: 'prefixed' }]);
  // allowText leaves out both text parts; the character style stays.
  const allowed = applyStylePreset({ ...call, allowText: true }, preset);
  assert.deepEqual([allowed.args.stylePrompt, allowed.args.negativePrompt, allowed.applied.textStyle, allowed.applied.negative.text], ['ink', '3d, {photo, text}, 1.3::text, logo::, lowres,\n photo', 'skipped', 'skipped']);
  // Already there whole (anywhere, at comma boundaries): not repeated; a part of it is not enough.
  for (const [prompt, status] of [['1girl, flat color,thick outline', 'present'], ['flat color, thick outline, 1girl', 'present'], ['1girl, flat color', 'prefixed'], ['1girl, flat colors, thick outline', 'prefixed']]) {
    const got = applyStylePreset({ ...call, characters: [{ prompt, useCoords: false }] }, preset);
    assert.deepEqual([got.applied.characterStyle.status, got.args.characters[0].prompt], [status, status === 'present' ? prompt : `flat color, thick outline, ${prompt}`], prompt);
  }
  // No character, or applyCharacterStyle:false: nothing is created or changed, and the switch is not passed on.
  const none = applyStylePreset({ mode: 't2i', stylePresetId: 'p', positivePrompt: '1girl' }, preset);
  assert.deepEqual(['characters' in none.args, none.applied.characterStyle.status], [false, 'no_character']);
  const off = applyStylePreset({ ...call, applyCharacterStyle: false }, preset);
  assert.deepEqual([off.args.characters, off.applied.characterStyle.status, 'applyCharacterStyle' in off.args], [call.characters, 'off', false]);
  // negativeRemove: exact top-level tags of the preset's negatives only; groups, braces, look-alikes and the call's own stay.
  const removed = applyStylePreset({ ...call, negativePrompt: 'photo, text', negativeRemove: [' photo ', 'text', 'logo', 'low'] }, preset);
  assert.equal(removed.args.negativePrompt, '3d, {photo, text}, 1.3::text, logo::, lowres, speech bubble, photo, text');
  assert.deepEqual(removed.applied.negative, { style: 'applied', text: 'applied', yours: 'appended', removed: ['photo', 'text'], notFound: ['logo', 'low'] });
  assert.equal('negativeRemove' in removed.args, false);
  // A tag inside a nested weighted group is not top-level: only the plain one is taken out, the group is written as it was.
  const nested = applyStylePreset({ ...call, negativeRemove: ['c', 'b'] }, item({ prompt: 'ink', negativePrompt: '2::a, 1.5::b::, c, d::, c, {1.2::c::}' }));
  assert.deepEqual([nested.args.negativePrompt, nested.applied.negative.removed, nested.applied.negative.notFound], ['2::a, 1.5::b::, c, d::, {1.2::c::}', ['c'], ['b']]);
  // Everything of a part removed says so; a preset without these fields reads back as before.
  const all = applyStylePreset({ ...call, negativeRemove: ['text', 'speech bubble'] }, item({ prompt: 'ink', textNegativePrompt: 'text, speech bubble' }));
  assert.deepEqual([all.args.negativePrompt, all.applied.negative], ['', { style: 'none', text: 'removed', removed: ['text', 'speech bubble'] }]);
  assert.deepEqual(Object.keys(applyStylePreset(call, item({ prompt: 'ink' })).applied), ['id', 'revision', 'name', 'stylePrompt', 'negativePrompt', 'negative']);
});

test('modules: on by default unless enabled:false, switched per call by mods, after the prompt and before the text style; the switch is not frozen', () => {
  // The server passes on the module rules of the shared text module, the same functions.
  for (const name of ['STYLE_MODULE_ID_RE', 'STYLE_PRESET_MODULE_LIMIT', 'writableModules', 'mergeStyleMods', 'parseStyleModsFlag', 'resolveStyleModules', 'renderStylePreset', 'matchStylePresetApplication'])
    assert.equal(serverStyle[name], sharedStyle[name], name);
  const preset = item({ prompt: 'ink', textStylePrompt: '-1::text::', negativePrompt: '3d', textNegativePrompt: 'text',
    modules: [{ id: 'rim', prompt: 'rim light', negativePrompt: 'flat lighting, photo' }, { id: 'ambient', enabled: false, prompt: 'ambient occlusion', negativePrompt: 'harsh shadow' }, { id: 'empty' }] });
  const call = { mode: 't2i', stylePresetId: 'p', positivePrompt: '1girl', stylePrompt: 'sketch', negativePrompt: 'hat' };
  const plain = applyStylePreset(call, preset);
  assert.deepEqual([plain.args.stylePrompt, plain.args.negativePrompt], ['ink, rim light, -1::text::, sketch', '3d, flat lighting, photo, text, hat']);
  assert.deepEqual([plain.applied.modules, plain.applied.unknownModules], [{ on: ['rim', 'empty'], off: ['ambient'] }, undefined]);
  // mods per id; an id the preset does not have is reported with the ids it has; the switches are not frozen.
  const switched = applyStylePreset({ ...call, mods: { rim: false, ambient: true, glow: false } }, preset);
  assert.deepEqual([switched.args.stylePrompt, switched.args.negativePrompt], ['ink, ambient occlusion, -1::text::, sketch', '3d, harsh shadow, text, hat']);
  assert.deepEqual([switched.applied.modules, switched.applied.unknownModules, switched.applied.availableModules], [{ on: ['ambient', 'empty'], off: ['rim'] }, ['glow'], ['rim', 'ambient', 'empty']]);
  assert.equal('mods' in switched.args, false);
  // negativeRemove reaches the negatives of the modules that are on, never the call's own; allowText keeps the module parts.
  const removed = applyStylePreset({ ...call, negativePrompt: 'photo', negativeRemove: ['photo', 'harsh shadow'] }, preset);
  assert.deepEqual([removed.args.negativePrompt, removed.applied.negative], ['3d, flat lighting, text, photo', { style: 'applied', text: 'applied', yours: 'appended', removed: ['photo'], notFound: ['harsh shadow'] }]);
  const allowed = applyStylePreset({ ...call, allowText: true, mods: { ambient: true } }, preset);
  assert.deepEqual([allowed.args.stylePrompt, allowed.args.negativePrompt, allowed.applied.textStyle], ['ink, rim light, ambient occlusion, sketch', '3d, flat lighting, photo, harsh shadow, hat', 'skipped']);
  // A module negative alone is the style negative: removing all of it says so.
  const only = applyStylePreset({ ...call, negativePrompt: '', negativeRemove: ['flat lighting', 'photo'] }, item({ modules: [{ id: 'rim', negativePrompt: 'flat lighting, photo' }] }));
  assert.deepEqual([only.args.negativePrompt, only.applied.negative.style], ['', 'removed']);
  // A preset without modules reads back as before, also with mods (all unknown).
  assert.equal('modules' in applyStylePreset(call, item({ prompt: 'ink' })).applied, false);
  assert.deepEqual(applyStylePreset({ ...call, mods: { rim: true } }, item({ prompt: 'ink' })).applied.availableModules, []);
});

test('every sampling value a stored preset may hold is one the call may take, and the payload the examples use is a valid stored preset', () => {
  const payload = { id: 'p', name: 'Preset', prompt: 'ink', group: '', createdAt: 'now', artists: [{ name: 'artist:a', weight: -1.5, enabled: true }], negativePrompt: '3d', textNegativePrompt: 'text', modules: [{ id: 'rim', name: 'Rim light', enabled: false, prompt: 'rim light', negativePrompt: 'flat' }, { id: 'glow' }], params: { model: 'nai-diffusion-5-full', steps: 28, cfgScale: 5, cfgRescale: 0, sampler: 'k_euler', noiseSchedule: 'karras', ucPreset: 1, qualityPreset: 'light' }, notes: 'x' };
  validateContract(payload, contractSchemas.libraryPayloads.style_preset);
  assert.deepEqual(Object.keys(contractSchemas.libraryPayloads.style_preset.properties.params.properties).sort(), [...STYLE_PRESET_PARAM_FIELDS].sort());
});

test('the preset read: one asset_library read of that style preset; an unknown id and a reply that is not the preset are refused', async () => {
  const calls = [];
  const bridge = reply => ({ async call(method, args, signal) { calls.push([method, args, signal]); return typeof reply === 'function' ? reply() : reply; } });
  const stored = { kind: 'style_preset', id: 'p', revision: 3, name: 'Preset', archived: false, payload: { id: 'p', name: 'Preset', prompt: 'ink', group: '', createdAt: 'now' } };
  const signal = AbortSignal.timeout(60_000);
  assert.deepEqual(await readStylePreset(bridge({ item: stored }), 'p', { signal }), { id: 'p', revision: 3, name: 'Preset', archived: false, payload: stored.payload });
  assert.deepEqual(calls, [['asset_library', { action: 'read', kind: 'style_preset', id: 'p' }, signal]]);
  const missing = await readStylePreset(bridge(() => { throw new BridgeError('library_not_found', 'This item or revision does not exist.', { trashId: 't1' }); }), 'gone').catch(error => error);
  assert.deepEqual([missing.code, missing.details], ['library_not_found', { field: 'stylePresetId', stylePresetId: 'gone', saved: false, hostDetails: { trashId: 't1' }, reason: 'style_preset_not_found' }]);
  assert.match(missing.message, /^stylePresetId "gone" is not a style preset in the library: This item or revision does not exist\. asset_library list/);
  const down = await readStylePreset(bridge(() => { throw new BridgeError('unavailable', 'The client is not running.'); }), 'p').catch(error => error);
  assert.deepEqual([down.code, down.details.saved], ['unavailable', false]);
  for (const reply of [null, {}, { item: { ...stored, id: 'q' } }, { item: { ...stored, kind: 'positive_preset' } }, { item: { ...stored, revision: 0 } }, { item: { ...stored, payload: { name: 'no prompt' } } }])
    assert.equal((await readStylePreset(bridge(reply), 'p').catch(error => error)).code, 'invalid_response', JSON.stringify(reply));
  // Anything that is not a host error is passed on as it is.
  await assert.rejects(readStylePreset(bridge(() => { throw new TypeError('bug'); }), 'p'), TypeError);
});

test('parity: the window writes a preset as this server does (client src/style-preset.ts): the same style, negative and settings for the same preset', async () => {
  const { createJiti } = await import('jiti');
  const { fileURLToPath } = await import('node:url');
  const client = await createJiti(import.meta.url, { moduleCache: false, fsCache: false }).import(fileURLToPath(new URL('../client/src/style-preset.ts', import.meta.url)));
  assert.deepEqual([...client.STYLE_PRESET_PARAM_FIELDS].sort(), [...STYLE_PRESET_PARAM_FIELDS].sort());
  const presets = [
    { prompt: ' ink lineart, flat color, ', artists: [{ name: ' artist:alpha ', weight: 1, enabled: true }, { name: 'artist:beta', weight: 1.3, enabled: true }, { name: 'artist:gamma', weight: -1.5, enabled: true }, { name: 'artist:off', weight: 1, enabled: false }, { name: ' ', weight: 1, enabled: true }, { name: 'artist:third', weight: 0.1 + 0.2, enabled: true }],
      modules: [{ id: 'rim', name: '轮廓光', enabled: true, prompt: '0.8::rim lighting::' }, { id: 'noDots', enabled: true, prompt: '-1::dithering::', negativePrompt: 'dithering, screentones' }, { id: 'lush', enabled: false, prompt: 'soft glow' }],
      negativePrompt: ' 3d, photo ,', textNegativePrompt: 'text, speech bubble', textStylePrompt: ' -1::text::, ', characterStylePrompt: 'flat color,thick outline', params: { model: 'nai-diffusion-5-full', steps: 28, cfgScale: 5, cfgRescale: 0, sampler: 'k_euler', noiseSchedule: 'karras', ucPreset: 0, qualityPreset: 'light' } },
    { prompt: 'watercolor' }, { prompt: '', artists: [{ name: 'artist:only', weight: 2, enabled: true }], textNegativePrompt: 'text' }, { prompt: ' , ', negativePrompt: '', params: { steps: 23 } },
  ];
  const call = { mode: 't2i', stylePresetId: 'p', positivePrompt: '1girl', seed: null, width: 832, height: 1216 };
  for (const payload of presets) for (const allowText of [false, true]) for (const mods of [undefined, { rim: false, lush: true }, { noDots: false }]) {
    const server = applyStylePreset({ ...call, allowText, ...(mods ? { mods } : {}) }, item(payload)), window = client.stylePresetApplication(payload, { allowText, mods, withParams: true });
    const label = `${JSON.stringify(payload).slice(0, 60)} allowText ${allowText} mods ${JSON.stringify(mods)}`;
    assert.equal(window.stylePrompt, server.args.stylePrompt, label);
    assert.equal(window.negativePrompt ?? '', server.args.negativePrompt, label);
    assert.deepEqual(window.params, Object.fromEntries((server.applied.params ?? []).map(key => [key, server.args[key]])), label);
    assert.equal(client.stylePresetStyleText(payload), stylePresetStyleText(payload), label);
  }
  // The character style before the first character: the same prompt from the window and the server.
  for (const prompt of ['1girl, red hair', '1girl, flat color, thick outline', ' , 1girl', '1.2::flat color, thick outline::, 1girl', 'flat color', '2::1girl, 1.5::flat color::, thick outline::, x', ' , ']) {
    const server = applyStylePreset({ ...call, characters: [{ prompt, useCoords: false }] }, item(presets[0]));
    assert.equal(client.characterStylePrefixed(prompt, presets[0].characterStylePrompt), server.args.characters[0].prompt, prompt);
  }
  // Without the switch the window applies no settings; the server always takes them as defaults of the call.
  assert.deepEqual(client.stylePresetApplication(presets[0], {}).params, {});
});

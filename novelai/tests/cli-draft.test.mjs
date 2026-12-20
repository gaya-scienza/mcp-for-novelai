// nai draft expansion (src/cli-draft.mjs) with a scripted style lookup. Offline; nothing is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandDraft, readDraft, withImageOverrides } from '../src/cli-draft.mjs';
import { CliUsageError } from '../src/cli-spec.mjs';

const params = { model: 'nai-diffusion-5-full', steps: 28, cfgScale: 5, cfgRescale: 0, sampler: 'k_euler', noiseSchedule: 'karras', ucPreset: 1, qualityPreset: 'light' };
const preset = (id, prompt) => ({ id, revision: 1, name: `Name ${id}`, archived: false, payload: { id, name: `Name ${id}`, prompt, group: '', createdAt: 'now', negativePrompt: `${id}-neg`, params } });
const lit = preset('lit', 'ink');
lit.payload.modules = [{ id: 'rim', prompt: 'rim light', negativePrompt: 'flat lighting' }, { id: 'ambient', enabled: false, prompt: 'ambient occlusion' }, { id: 'glow', prompt: 'glow' }];
const presets = { def: preset('def', 'ink'), other: preset('other', 'oil'), lit };
/** A lookup like resolveStyle: undefined is the default (null when none), else an id or exact name. */
const lookupWith = (defaultId = 'def') => {
  const calls = [];
  const lookup = async selector => {
    calls.push(selector);
    if (selector === undefined) return defaultId ? presets[defaultId] : null;
    return presets[selector] ?? Object.values(presets).find(item => item.name === selector) ?? assert.fail(`unknown ${selector}`);
  };
  return { lookup, calls };
};
const expand = (input, { overrides = {}, defaultId, ...rest } = {}) => {
  const { lookup, calls } = lookupWith(defaultId);
  return expandDraft({ input, overrides, ...rest }, lookup).then(result => ({ ...result, calls }));
};
const size = { width: 832, height: 1216 };
// A history recipe / expanded plan: everything prepare_recipe needs, written out.
const raw = { mode: 't2i', ...params, ...size, seed: 7, positivePrompt: '1girl', stylePrompt: 'pencil', negativePrompt: 'blurry' };
const usageError = pattern => error => error instanceof CliUsageError && pattern.test(error.message);

test('drafts take the CLI default even with their own stylePrompt, empty or not', async () => {
  const { items, styles, calls } = await expand({ items: [
    { scene: 'a', ...size }, { scene: 'b', stylePrompt: '', ...size }, { scene: 'c', stylePrompt: 'sketch', ...size },
  ] });
  assert.deepEqual(items.map(item => [item.name, item.stylePrompt, item.negativePrompt, item.steps]),
    [['01', 'ink', 'def-neg', 28], ['02', 'ink', 'def-neg', 28], ['03', 'ink, sketch', 'def-neg', 28]]);
  assert.deepEqual(styles, [{ id: 'def', revision: 1, name: 'Name def' }]);
  assert.deepEqual(calls, [undefined], 'the default is read once per plan');
});

test('a complete raw recipe is left as written; its re-expansion is stable', async () => {
  const once = await expand(raw);
  assert.deepEqual(once.items, [{ name: 'image', ...raw }]);
  assert.deepEqual([once.styles, once.calls], [[], []]);
  const draft = await expand({ scene: 'girl', ...size });
  const again = await expand({ items: draft.items });
  assert.deepEqual(again.items, draft.items, 'an expanded plan is not styled twice');
  assert.deepEqual(again.calls, []);
});

test('no default: raw recipes stay intact, a scene with sampling settings needs no empty prompt fields', async () => {
  assert.deepEqual((await expand(raw, { defaultId: null })).items, [{ name: 'image', ...raw }]);
  const { items } = await expand({ scene: 'a', ...params, ...size }, { defaultId: null });
  assert.deepEqual([items[0].stylePrompt, items[0].negativePrompt], ['', '']);
  await assert.rejects(expand({ scene: 'a', ...size }, { defaultId: null }), usageError(/nai style default set/));
});

test('shorthand makes a draft, a named style beats the raw rule, --no-style skips the default', async () => {
  const { positivePrompt, ...rest } = raw;
  const scene = await expand({ ...rest, scene: positivePrompt });
  assert.deepEqual([scene.items[0].stylePrompt, scene.items[0].negativePrompt, scene.calls], ['ink, pencil', 'def-neg, blurry', [undefined]]);
  const character = await expand({ ...raw, character: 'cat ears' });
  assert.equal(character.items[0].stylePrompt, 'ink, pencil');
  const named = await expand(raw, { style: 'Name other' });
  assert.deepEqual([named.items[0].stylePrompt, named.styles.map(style => style.id)], ['oil, pencil', ['other']]);
  const local = await expand({ items: [{ ...raw, style: 'other' }] });
  assert.equal(local.items[0].stylePrompt, 'oil, pencil');
  const none = await expand({ scene: 'a', stylePrompt: 's', negativePrompt: 'n', ...params, ...size }, { noStyle: true });
  assert.deepEqual([none.items[0].stylePrompt, none.calls], ['s', []]);
});

test('stylePresetId stays an exact id', async () => {
  const { items, styles } = await expand({ ...raw, stylePresetId: 'other' });
  assert.equal(items[0].stylePrompt, 'oil, pencil');
  assert.equal(items[0].stylePresetId, undefined, 'the expansion is plain text');
  assert.deepEqual(styles.map(style => style.id), ['other']);
  await assert.rejects(expand({ ...raw, stylePresetId: 'Name other' }), usageError(/exact id/));
  await assert.rejects(expand({ ...raw, stylePresetId: 'other' }, { style: 'def' }), usageError(/one style selector/));
});

test('no hidden size: a draft without width/height is refused', async () => {
  await assert.rejects(expand({ scene: 'a' }), usageError(/Missing width, height/));
});

test('names: unnamed items are numbered, written names avoid collisions, a lone image is "image"', async () => {
  assert.deepEqual((await expand([{ scene: 'a', ...size }, { scene: 'b', ...size }])).items.map(item => item.name), ['01', '02']);
  assert.deepEqual((await expand({ items: [{ scene: 'a', ...size }, { name: '03', scene: 'b', ...size }, { scene: 'c', ...size }] })).items.map(item => item.name), ['01', '03', '04']);
  assert.equal((await expand({ name: 'cover', scene: 'a', ...size })).items[0].name, 'cover');
  await assert.rejects(expand([{ name: 'x', scene: 'a', ...size }, { name: 'X', scene: 'b', ...size }]), usageError(/repeats/));
  await assert.rejects(expand([{ name: 'a/b', scene: 'a', ...size }]), usageError(/safe file name/));
});

test('count: kept on the expanded item, out of the recipe; --count replaces every item\'s', async () => {
  const { items } = await expand({ defaults: { count: 2 }, items: [{ scene: 'a', ...size }, { scene: 'b', count: 3, ...size }, { scene: 'c', ...size, count: 1 }] });
  assert.deepEqual(items.map(item => [item.name, item.count]), [['01', 2], ['02', 3], ['03', 1]]);
  assert.deepEqual(Object.keys(items[0]).slice(0, 2), ['name', 'count']);
  const single = await expand({ scene: 'a', count: 4, ...size });
  assert.equal(single.items[0].count, 4);
  assert.equal(Object.hasOwn((await expand({ scene: 'a', ...size })).items[0], 'count'), false);
  const forced = await expand([{ scene: 'a', count: 7, ...size }, { scene: 'b', ...size }], { count: 2 });
  assert.deepEqual(forced.items.map(item => item.count), [2, 2]);
  const again = await expand({ items: forced.items });
  assert.deepEqual(again.items, forced.items, 'a resolved plan with counts re-expands unchanged');
  await assert.rejects(expand({ scene: 'a', count: 201, ...size }), usageError(/count must be an integer/));
  await assert.rejects(expand([{ scene: 'a', ...size }, { scene: 'b', ...size }], { count: 101 }), usageError(/202 images/));
  await assert.rejects(expand({ mode: 'upscale', count: 2 }), usageError(/count must be 1/));
});

test('readDraft: --count joins the intent, not the recipe overrides', async () => {
  const draft = await readDraft({ options: { scene: 'a', count: 3, width: 832 } });
  assert.deepEqual(draft, { input: { scene: 'a' }, overrides: { width: 832 }, count: 3 });
  assert.equal(Object.hasOwn(await readDraft({ options: { scene: 'a' } }), 'count'), false);
  for (const count of [0, 1.5, 201]) await assert.rejects(expand({ scene: 'a', ...size }, { count }), usageError(/--count/));
});

test('characters: plain descriptions become unpositioned characters and make a draft; objects stay', async () => {
  const placed = { prompt: 'boy', useCoords: true, x: 0.3, y: 0.5 };
  const { items, calls } = await expand({ ...raw, characters: ['cat ears', placed] });
  assert.deepEqual(items[0].characters, [{ prompt: 'cat ears', useCoords: false }, placed]);
  assert.equal(items[0].stylePrompt, 'ink, pencil', 'a text character makes the item a draft');
  assert.deepEqual(calls, [undefined]);
  const objects = await expand({ ...raw, characters: [{ prompt: 'cat ears', useCoords: false }] });
  assert.equal(objects.items[0].stylePrompt, 'pencil', 'written objects leave a raw recipe raw');
});

test('mods: --mods parses to switches, merges per id over defaults and items, and a raw recipe with mods takes the default style', async () => {
  assert.deepEqual((await readDraft({ options: { scene: 'a', mods: ['-rim,+ambient', 'glow', '-glow'] } })).overrides, { mods: { rim: false, ambient: true, glow: false } });
  assert.equal(Object.hasOwn((await readDraft({ options: { scene: 'a', mods: [' , '] } })).overrides, 'mods'), false, 'no switch, no mods');
  for (const mods of [['+'], ['-'], ['a b'], ['--rim']]) await assert.rejects(readDraft({ options: { scene: 'a', mods } }), usageError(/--mods/), JSON.stringify(mods));
  // Three layers: defaults, then the item, then the flag; each id keeps the last switch, the others stay.
  const plan = { defaults: { ...size, mods: { rim: false, ambient: true } }, items: [{ scene: 'a' }, { scene: 'b', mods: { rim: true } }, { scene: 'c', mods: { ambient: false, glow: false } }] };
  const { items, warnings } = await expand(plan, { style: 'lit' });
  assert.deepEqual(items.map(item => item.stylePrompt), ['ink, ambient occlusion, glow', 'ink, rim light, ambient occlusion, glow', 'ink']);
  assert.deepEqual(items.map(item => Object.hasOwn(item, 'mods')), [false, false, false], 'the expansion is plain text');
  assert.deepEqual(warnings, []);
  const flagged = await expand(plan, { style: 'lit', overrides: { mods: { glow: false, rim: true } } });
  assert.deepEqual(flagged.items.map(item => item.stylePrompt), ['ink, rim light, ambient occlusion', 'ink, rim light, ambient occlusion', 'ink, rim light']);
  // An unknown id: a warning, the other switches applied.
  const unknown = await expand({ scene: 'a', ...size, mods: { rim: false, halo: true } }, { style: 'lit' });
  assert.deepEqual([unknown.items[0].stylePrompt, unknown.warnings.map(warning => [warning.name, warning.code, warning.unknownModules])], ['ink, glow', [['image', 'style_module_unknown', ['halo']]]]);
  // A complete raw recipe stays raw, unless it switches modules: then it takes the default style like any draft.
  const switched = await expand({ ...raw, mods: { rim: false } }, { defaultId: 'lit' });
  assert.deepEqual([switched.items[0].stylePrompt, switched.calls], ['ink, glow, pencil', [undefined]]);
  // Without a preset, mods is refused as prepare_recipe refuses it; a malformed layer is refused, never dropped.
  await assert.rejects(expand({ ...raw, mods: { rim: false } }, { defaultId: null }), usageError(/mods only switches/));
  await assert.rejects(expand({ defaults: { ...size, mods: { rim: 'off' } }, items: [{ scene: 'a' }] }, { style: 'lit' }), usageError(/Item 0 .*mods must be an object/));
  await assert.rejects(expand({ scene: 'a', ...size, mods: ['rim'] }, { style: 'lit' }), usageError(/mods must be an object/));
});

test('withImageOverrides: --mods lays its switches over the recipe per id; no mods key when neither has one', () => {
  assert.deepEqual(withImageOverrides({ mode: 't2i', mods: { rim: false, glow: true } }, { mods: { glow: false } }), { mode: 't2i', mods: { rim: false, glow: false } });
  assert.deepEqual(withImageOverrides({ mode: 't2i' }, { mods: { rim: true } }), { mode: 't2i', mods: { rim: true } });
  assert.deepEqual(withImageOverrides({ mode: 't2i' }, { width: 832 }), { mode: 't2i', width: 832 });
  assert.deepEqual(withImageOverrides({ mode: 't2i', mods: {} }, {}), { mode: 't2i' });
  assert.throws(() => withImageOverrides({ mode: 't2i', mods: 'rim' }, {}), usageError(/mods must be an object/));
});

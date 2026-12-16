/** In-memory CLI + MCP, isolated data/project and a recording host. No app or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { imagePath } from '../src/cli-image-inputs.mjs';
import { openSession, runCommand, ToolFailure } from '../src/cli-run.mjs';
import { parseCommandLine } from '../src/cli-spec.mjs';
import { historyToRecipe } from '../src/cli-recipe.mjs';
import { sanitize } from '../src/bridge-client.mjs';
import { encodeMaskPng } from '../src/recipe-masks.mjs';
import { recipeHash } from '../src/recipe-queue.mjs';

const png = encodeMaskPng(new Uint8Array(64 * 64).fill(1), 64, 64);
const mask = encodeMaskPng(new Uint8Array(64 * 64).fill(1, 0, 64 * 32), 64, 64);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const facts = bytes => ({ width: 64, height: 64, mimeType: 'image/png', sha256: hash(bytes), byteLength: bytes.length });
const params = { model: 'nai-diffusion-5-full', steps: 25, cfgScale: 5, sampler: 'k_euler', noiseSchedule: 'karras', ucPreset: 0,
  qualityPreset: 'standard', stylePrompt: '', positivePrompt: 'garden', negativePrompt: '', seed: 123 };
const source = { ...facts(png), origin: { kind: 'file', name: 'sky.png' } };
const reference = { ...source, kind: 'precise', type: 'character', sameOutfit: true, strength: 1.2 };
const snapshot = { version: 1, mode: 'i2i', settings: { mode: 'i2i', strength: 0.65, extraNoiseSeed: 654 }, source, references: [reference] };
const kind = 'reference_preset';
const row = { kind, id: 'p1', revision: 2, name: 'MK III', group: '动力甲', referenceKind: 'precise', preciseType: 'character_mainoutfit', strength: 1.7, fidelity: 0.75, notes: 'colors', archived: false };
const result = value => ({ structuredContent: value, content: [] });

function picture(args, bytes = png) {
  const input = args.action === 'input-image';
  return { kind: args.kind, id: args.id, revision: args.revision, variant: args.variant ?? 'thumbnail', ...facts(bytes),
    assetId: input ? `blob:${hash(bytes)}` : args.assetId ?? 'path:abc', role: !input ? 'original' : args.slot === 'reference' ? `reference:${args.index}` : args.slot,
    ...(input && { slot: args.slot, ...(args.index !== undefined && { index: args.index }) }),
    sourceMimeType: 'image/png', sourceWidth: 64, sourceHeight: 64, sourceByteLength: bytes.length, sourceSha256: hash(bytes),
    contentBinding: 'recorded-sha256', data: bytes.toString('base64') };
}

/** Simulate the host snapshot and content bindings; the real MCP validates the reply and its inputHash. */
function recipeReply({ mode, authored, assets }, preview) {
  const params = authored.inpaintRecipe ?? authored.params;
  Object.assign(params, { smea: false, smeaDyn: false, variety: false, fileNamePrefix: '' });
  const reviewInput = { mode, authored, recipeScope: mode === 'inpaint' ? 'independent_inpaint' : 'plain',
    assets: assets.map(({ role, mimeType, sha256 }) => ({ role, mimeType, sha256, width: 64, height: 64 })),
    effective: { sampling: { sampleCount: 1 }, request: { model: params.model, input: params.positivePrompt, parameters: { n_samples: 1, negative_prompt: '' } } },
    readiness: { status: 'ready', issues: [] }, unusedInputs: [] };
  const id = preview ? null : randomUUID();
  return { recipeId: id, recipeRevision: preview ? null : 1, ...(preview && { preview, saved: false }), inputHash: recipeHash(reviewInput),
    snapshot: { schemaVersion: 1, mode, workspaceId: preview ? null : `recipe:${id}`, revision: preview ? null : 1, reviewInput },
    assetRefs: assets.filter(asset => asset.ref), assetBlobs: assets.filter(asset => !asset.ref).map(({ ticket, historyInput, ...blob }) => blob),
    assetBytes: Object.fromEntries(assets.map(asset => [asset.role, asset.byteLength])) };
}

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'cli-references-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const state = { cwd, rows: [row], calls: [], snapshot };
  const bridgeClient = { async call(method, args) {
    state.calls.push({ method, ...structuredClone(args) });
    if (method === 'stage_recipe_input') return { ...facts(Buffer.from(args.data, 'base64')), ticket: randomUUID(), ...state.stage };
    if (['put_queue_recipe', 'preview_queue_recipe'].includes(method)) {
      const reply = recipeReply(args.preparation, method === 'preview_queue_recipe');
      state.tamper?.(reply);
      return reply;
    }
    assert.equal(method, 'asset_library');
    if (args.action === 'find-references') {
      const rows = state.rows.filter(item => (!args.selector || [item.id, item.name].includes(args.selector)) && (args.group === undefined || item.group === args.group));
      const { offset = 0, limit = 10 } = args, end = offset + limit, hasMore = end < rows.length;
      return { items: rows.slice(offset, end), total: rows.length, limit, offset, hasMore, nextOffset: hasMore ? end : null, revision: 35 };
    }
    if (args.action === 'uses') return { items: [{ id: 'h' }], total: 1, revision: 35, hasMore: false };
    if (args.action === 'image' || args.action === 'input-image') return { ...picture(args, args.slot === 'mask' ? mask : png), ...state.image };
    if (args.action === 'read' && args.kind === 'history') return { item: { kind: 'history', id: args.id, revision: args.revision ?? 4, name: 'picture',
      preview: { assetId: 'thumbnail' }, payload: { params, actualSeed: 765, model: params.model, width: 512, height: 512, inputSnapshot: state.snapshot } },
      assets: [{ role: 'thumbnail', assetId: 'thumbnail' }, { role: 'original', assetId: 'path:original' }] };
    if (args.action === 'list' && args.kinds?.includes('style_preset')) return { items: [{ kind: 'style_preset', id: 'ink', name: 'ink', revision: 1 }], total: 1, revision: 9 };
    if (args.action === 'read' && args.kind === 'style_preset') return { item: { kind: 'style_preset', id: 'ink', revision: 1, name: 'ink', payload: { name: 'ink', prompt: 'ink', params } } };
    if (args.action === 'read' && args.kind === kind) return { item: { ...row, revision: args.revision, payload: { ...row, kind: 'precise', strength: args.revision === 1 ? 0.2 : row.strength } } };
    if (args.action === 'create') return { item: { ...row, revision: 1, name: args.patch.name }, revision: 41 };
    if (args.command === 'delete') return { deleted: [{ ...args.items[0], ...(!args.preview && { trashId: 'trash-1' }) }], revision: 46, effects: { uses: 1 } };
    if (args.action === 'mutate') return { items: [{ ...row, revision: args.items[0].expectedRevision + 1 }], revision: 42 };
    assert.fail(`Unexpected ${method}:${args.action}`);
  } };
  const batchId = randomUUID();
  const connect = async options => {
    const session = await openSession(options);
    return { ...session, call: (tool, args, signal) => {
      if (tool === 'enqueue_recipes' || tool === 'read_queue') {
        state.calls.push({ method: tool, ...args });
        return result(tool === 'enqueue_recipes' ? { batchId, status: 'enqueued', count: 1 } : { batchId, count: 1, status: 'succeeded' });
      }
      return session.call(tool, args, signal);
    } };
  };
  state.nai = async (...argv) => (await runCommand(parseCommandLine(argv), { io: { cwd }, resolved: { dataRoot: cwd }, serverOptions: { bridgeClient, projectRoot: cwd }, connect })).output;
  state.json = async file => JSON.parse(await readFile(join(cwd, file), 'utf8'));
  state.write = (file, value) => writeFile(join(cwd, file), Buffer.isBuffer(value) ? value : JSON.stringify(value));
  return state;
}

test('ref add uses staged files, history originals or captured slots without copying to an inbox', async t => {
  const { nai, write, cwd, calls } = await fixture(t);
  await write('御甲.png', png);
  const created = await nai('ref', 'add', './御甲.png', '--group', '甲', '--type', 'outfit', '--strength', '1.8', '--notes', 'gold');
  assert.equal(created.item.name, '御甲');
  assert.deepEqual(calls.map(item => item.method), ['stage_recipe_input', 'asset_library']);
  assert.deepEqual(calls[0], { method: 'stage_recipe_input', data: png.toString('base64'), originalName: '御甲.png' });
  assert.deepEqual(calls[1].patch, { name: '御甲', group: '甲', preciseType: 'costume', referenceKind: 'precise', strength: 1.8, notes: 'gold' });
  assert.deepEqual(calls[1].image, { kind: 'staged', ticket: calls[1].image.ticket, sha256: hash(png), byteLength: png.length, originalName: '御甲.png' });
  assert.deepEqual(await readdir(cwd), ['御甲.png']);
  await nai('ref', 'add', '--from-history', 'abc', '--name', 'ref');
  assert.deepEqual(calls.at(-1).image, { kind: 'history', id: 'abc', revision: 4, assetId: 'path:original' });
  assert.deepEqual(calls.at(-1).patch, { name: 'ref', preciseType: 'character', referenceKind: 'precise', strength: 1 });
  for (const slot of ['source', 'reference:0']) {
    await nai('ref', 'add', '--from-input', 'h', '--slot', slot, '--vibe', '--info-extracted', '0.55');
    assert.deepEqual(calls.at(-1).image, { kind: 'history_input', id: 'h', revision: 4, slot: slot.split(':')[0], ...(slot === 'source' ? {} : { index: 0 }), sha256: hash(png) });
    assert.equal(calls.at(-1).patch.referenceKind, 'vibe'); assert.equal(calls.at(-1).patch.infoExtracted, 0.55);
  }
  await assert.rejects(nai('ref', 'add', '--from-input', 'h', '--slot', 'mask'), /--slot/);
  await assert.rejects(nai('ref', 'add', 'missing.png'), error => error instanceof ToolFailure && error.error.code === 'invalid_input');
});

test('ref list pages, show/uses/save select exactly and edits including archive and delete use CAS', async t => {
  const h = await fixture(t), { nai, calls } = h;
  h.rows = [row, { ...row, id: 'p2', group: '另组' }];
  const page = await nai('ref', 'list', '-q', 'MK', '--limit', '1', '--all', '--archived');
  assert.deepEqual(page.items.map(item => item.id), ['p1', 'p2']); assert.equal(page.hasMore, false);
  assert.equal(calls[1].offset, 1); assert.equal(calls[1].includeArchived, true);
  await nai('ref', 'list', '--group', row.group, '--type', 'outfit', '--limit', '100');
  assert.equal(calls.at(-1).preciseType, 'costume');
  await assert.rejects(nai('ref', 'show', row.name), /p1.*动力甲.*p2.*另组/);
  const detail = await nai('ref', 'show', row.name, '--group', row.group);
  assert.equal(detail.item.payload.notes, 'colors'); assert.equal(detail.uses, 1);
  assert.equal((await nai('ref', 'uses', 'p1', '--limit', '100')).items[0].id, 'h');
  for (const flags of [[], ['--thumb']]) {
    const save = await nai('ref', 'save', 'p1', ...flags, '-o', 'ref.png');
    assert.deepEqual(await readFile(save.savedImages[0].file), png);
    assert.equal(calls.at(-1).variant, flags.length ? 'thumbnail' : 'original');
  }
  await nai('ref', 'set', row.name, '--in-group', row.group, '--name', 'new', '--group', 'g', '--strength', '2.4', '--type', 'character_style', '--no-same-outfit', '--archive');
  assert.deepEqual(calls.at(-2).patch, { name: 'new', group: 'g', strength: 2.4, preciseType: 'character&style_anyoutfit' });
  assert.equal(calls.at(-2).items[0].expectedRevision, 2);
  assert.deepEqual(calls.at(-1).patch, { archived: true }); assert.equal(calls.at(-1).items[0].expectedRevision, 3);
  await nai('ref', 'set', 'p1', '--unarchive'); assert.deepEqual(calls.at(-1).patch, { archived: false });
  await nai('ref', 'set', 'p1', '--vibe', '--strength', '0.7'); assert.equal(calls.at(-1).patch.referenceKind, 'vibe');
  assert.equal((await nai('ref', 'rm', 'p1', '--preview')).effects.uses, 1); assert.equal(calls.at(-1).preview, true);
  assert.equal((await nai('ref', 'rm', 'p1')).trashId, 'trash-1'); assert.equal(calls.at(-1).items[0].expectedRevision, 2);
});

test('resolve relocates files without staging, pins history and presets, and applies model-specific defaults once', async t => {
  const h = await fixture(t), { cwd, write, nai, calls, json } = h;
  await mkdir(join(cwd, 'plans'));
  const draft = { ...params, mode: 'i2i', source: { file: 'crop.png' }, references: [{ ref: row.name, group: row.group },
    { ref: row.name, group: row.group, type: 'style', strength: 0 }, { history: 'h', revision: 3 }, { file: '~/never-opened.png', type: 'outfit', sameOutfit: true }] };
  await write('plans/draft.json', draft);
  await nai('resolve', '-f', 'plans/draft.json', '--ref', './other.png', '--ref', '{"ref":"p1","strength":2}', '-o', 'moved/plan.json');
  const [item] = (await json('moved/plan.json')).items;
  assert.deepEqual(item.source, { file: join(cwd, 'plans', 'crop.png') });
  const image = { kind, referenceId: row.id, referenceRevision: 2 };
  assert.deepEqual(item.references[0], { image, type: 'character', sameOutfit: true, strength: 1.7 });
  assert.deepEqual(item.references[1], { image, type: 'style', strength: 0 });
  assert.deepEqual(item.references[2].image, { kind: 'history', historyId: 'h', historyRevision: 3, assetId: 'path:original' });
  assert.equal(item.references[3].file, join(homedir(), 'never-opened.png'));
  assert.equal(item.references[4].file, join(cwd, 'other.png')); assert.equal(item.references[5].strength, 2);
  assert.equal(calls.filter(call => call.selector === row.name).length, 1);
  assert.ok(calls.every(call => call.method === 'asset_library' && ['find-references', 'read'].includes(call.action)));
  await write('v45.json', { ...draft, source: { ref: 'p1' }, model: 'nai-diffusion-4-5-full', references: [{ ref: 'p1', revision: 1 }, { ref: 'p1', fidelity: 0.5, strength: 1 }] });
  await nai('resolve', '-f', 'v45.json', '-o', 'v45-plan.json');
  const [v45] = (await json('v45-plan.json')).items;
  assert.deepEqual(v45.source, image);
  assert.deepEqual(v45.references[0], { image: { ...image, referenceRevision: 1 }, type: 'character', strength: 0.2, fidelity: 0.75 });
  assert.equal(v45.references[1].fidelity, 0.5);
  await write('bad.json', { ...draft, source: { ref: row.name, strength: 2 } });
  await assert.rejects(nai('resolve', '-f', 'bad.json'), /source.strength/);
  h.rows = [{ ...row, referenceKind: 'vibe' }];
  await assert.rejects(nai('resolve', '-f', 'plans/draft.json'), /Vibe Transfer/);
  await write('override.json', { ...draft, source: { ref: row.name }, references: [{ ref: row.name, type: 'style' }] });
  await nai('resolve', '-f', 'override.json');
});

test('local and preset images reach prepare/preview/batch/generate; resume uses the frozen run after deleting all inputs', async t => {
  const h = await fixture(t), { cwd, write, nai, calls } = h;
  await mkdir(join(cwd, 'work')); await write('work/base.png', png); await write('work/ref.png', png);
  const draft = { ...params, mode: 'i2i', strength: 0.5, source: { file: 'base.png' }, references: [{ file: 'ref.png' }, { ref: 'p1' }] };
  await write('work/draft.json', draft);
  const preview = await nai('prepare', '-f', 'work/draft.json', '--preview');
  assert.equal(preview.preview, true); assert.equal(calls.at(-1).method, 'preview_queue_recipe');
  const [base, ref, preset] = calls.at(-1).preparation.assets;
  assert.deepEqual(base.origin, { kind: 'file', name: 'base.png' }); assert.ok(base.ticket); assert.equal(base.sha256, hash(png));
  assert.deepEqual(ref.origin, { kind: 'file', name: 'ref.png' }); assert.equal(ref.role, 'preciseReferences:0');
  assert.deepEqual(preset.ref, { kind, id: 'p1', revision: 2 });
  assert.ok(!JSON.stringify(calls).includes(cwd)); assert.ok(!JSON.stringify(calls).includes('__cli_'));
  assert.deepEqual(await readdir(cwd), ['work']);
  await write('work/plan.json', { defaults: draft, items: [{}, {}] });
  const batch = await nai('batch', 'prepare', '-f', 'work/plan.json', '-o', 'prepared.json');
  assert.equal(batch.ready, 2);
  await write('work/batch-draft.json', { defaults: { style: 'ink', source: { file: 'base.png' } }, items: [{ scene: 'morning', references: [{ ref: 'p1' }] }] });
  assert.equal((await nai('batch', 'prepare', '-f', 'work/batch-draft.json', '-o', 'receipt.json')).ready, 1);
  const key = 'with-local-files';
  const started = await nai('generate', '-f', 'work/draft.json', '--key', key);
  assert.equal(started.batch.status, 'succeeded');
  await rm(join(cwd, 'work'), { recursive: true }); h.rows = [];
  const count = calls.length;
  const resumed = await nai('generate', 'resume', key);
  assert.equal(resumed.reused, true); assert.equal(resumed.batch.batchId, started.batch.batchId);
  assert.deepEqual(calls.slice(count).map(call => call.method), ['read_queue']);
});

test('asset reads preserve inputSnapshot.settings through both sanitizers; captured inputs download and replay by hash', async t => {
  const h = await fixture(t), { nai, calls, json } = h;
  const view = await nai('asset', 'read', 'h');
  assert.equal(view.assetId, 'path:original'); assert.deepEqual(view.inputSnapshot, snapshot);
  assert.deepEqual(sanitize({ settings: { hidden: true }, item: { payload: { inputSnapshot: snapshot } } }), { item: { payload: { inputSnapshot: snapshot } } });
  const downloaded = await nai('asset', 'input-image', 'h', '--slot', 'reference', '--index', '0', '--original', '-o', 'taken.png');
  assert.deepEqual(await readFile(downloaded.savedImages[0].file), png);
  assert.equal(downloaded.assetId, `blob:${hash(png)}`); assert.equal(downloaded.role, 'reference:0');
  await nai('asset', 'recipe', 'h', '--replay', '-o', 'replay.json');
  const draft = await json('replay.json');
  assert.equal(draft.seed, 765); assert.equal(draft.extraNoiseSeed, 654); assert.equal(draft.strength, 0.65);
  assert.deepEqual(draft.references[0].image, { kind: 'history_input', historyId: 'h', historyRevision: 4, slot: 'reference', index: 0, sha256: hash(png) });
  await nai('prepare', '-f', 'replay.json');
  const [base, ref] = calls.at(-1).preparation.assets;
  assert.deepEqual(base.historyInput, { id: 'h', revision: 4, slot: 'source' });
  assert.deepEqual(ref.historyInput, { id: 'h', revision: 4, slot: 'reference', index: 0 });
  h.snapshot = { ...snapshot, mode: 'inpaint', settings: { mode: 'inpaint', model: `${params.model}-inpainting`, strength: 0.8 }, references: [], mask: { ...facts(mask), origin: { kind: 'canvas' } } };
  await nai('asset', 'recipe', 'h', '--replay', '-o', 'mask.json');
  const prepared = await nai('prepare', '-f', 'mask.json');
  assert.equal(prepared.mask.selectedCells, 32); assert.equal(prepared.mask.totalCells, 64);
  assert.equal(calls.at(-2).variant, 'original'); assert.equal(calls.at(-2).slot, 'mask');
  assert.deepEqual(calls.at(-1).preparation.assets[1], { role: 'mask', mimeType: 'image/png', sha256: hash(mask), byteLength: mask.length, historyInput: { id: 'h', revision: 4, slot: 'mask' } });
  h.snapshot = undefined;
  await assert.rejects(nai('asset', 'recipe', 'h', '--replay', '-o', 'old.json'), e => e.error.code === 'recipe_not_reproducible' && /inputSnapshot/.test(e.message));
  assert.ok(!(await readdir(h.cwd)).includes('old.json'));
  const replay = settings => historyToRecipe({ ...view, inputSnapshot: { ...snapshot, references: [], mode: settings.mode, settings } }, { replay: true }).recipe;
  assert.equal(replay({ mode: 'enhance', magnitude: 3, scale: 'max', extraNoiseSeed: 88 }).magnitude, 3);
  assert.equal(replay({ mode: 'director', tool: 'emotion', options: { emotion: 'happy', emotionLevel: 3 } }).emotionLevel, 3);
  assert.equal(replay({ mode: 'upscale', scale: 2 }).source.slot, 'source');
  assert.throws(() => replay({ mode: 'upscale', scale: 4 }), /4x/);
  assert.throws(() => historyToRecipe({ ...view, actualSeed: -1 }, { replay: true }), /actualSeed/);
  assert.throws(() => historyToRecipe({ ...view, inputSnapshot: { ...snapshot, references: [{ kind: 'vibe' }] } }, { replay: true }), /Vibe/);
});

test('changed file or history bytes, rotated originals and tampered returned blobs are not adopted', async t => {
  const h = await fixture(t), { write, nai, calls } = h;
  assert.equal(imagePath('~/sub/file.png', h.cwd), join(homedir(), 'sub', 'file.png'));
  if (process.platform === 'win32') assert.equal(imagePath('~\\sub\\file.png', h.cwd), join(homedir(), 'sub', 'file.png'));
  await write('file.png', png);
  const rel = relative(homedir(), join(h.cwd, 'file.png'));
  // On Windows runners TEMP (D:) and HOME (C:) can live on different drives, where relative() returns an absolute D:\ path.
  const spec = isAbsolute(rel) ? './file.png' : `~/${rel.replaceAll('\\', '/')}`;
  await write('plan.json', { mode: 'upscale', source: { file: spec } });
  h.stage = { orientation: 6 };
  await assert.rejects(nai('prepare', '-f', 'plan.json'), e => e.error.details.reason === 'source_orientation_unsupported');
  h.stage = { sha256: 'f'.repeat(64) };
  await assert.rejects(nai('prepare', '-f', 'plan.json'), e => e.error.code === 'invalid_response');
  assert.ok(calls.every(call => call.method === 'stage_recipe_input'));
  h.stage = {};
  h.tamper = reply => { reply.assetBlobs[0].byteLength++; };
  await assert.rejects(nai('prepare', '-f', 'plan.json'), e => e.error.code === 'recipe_identity_unconfirmed');
  h.tamper = undefined;
  await write('plan.json', { mode: 'upscale', source: { kind: 'history_input', historyId: 'h', historyRevision: 4, slot: 'source', sha256: 'b'.repeat(64) } });
  await assert.rejects(nai('prepare', '-f', 'plan.json'), e => e.error.details.reason === 'source_hash_mismatch');
  assert.equal(calls.at(-1).action, 'input-image');
  h.image = { slot: 'mask' };
  await assert.rejects(nai('asset', 'input-image', 'h', '--slot', 'source', '-o', 'wrong.png'), e => e.error.code === 'invalid_response');
});

test('source/ref flags support JSON, group/name and explicit prefixes; scene implies i2i at 0.7', async t => {
  const { nai, json, write, calls, cwd } = await fixture(t);
  const scene = ['--scene', 'trees', '--style', 'ink', '--source', './crop.png', '--ref', 'ref:动力甲/MK III', '--ref', 'history:h', '--ref', 'file:no-extension'];
  await nai('resolve', ...scene, '-o', 'plan.json');
  const [draft] = (await json('plan.json')).items;
  assert.equal(draft.mode, 'i2i'); assert.equal(draft.strength, 0.7);
  assert.equal(draft.source.file, join(cwd, 'crop.png'));
  assert.equal(draft.references[0].image.referenceId, 'p1'); assert.equal(draft.references[1].image.historyId, 'h');
  assert.equal(draft.references[2].file, join(cwd, 'no-extension'));
  await write('crop.png', png); await write('no-extension', png);
  await nai('prepare', ...scene, '--strength', '0.25');
  assert.equal(calls.at(-1).preparation.authored.i2iParams.strength, 0.25);
  await nai('generate', '--scene', 'garden', '--style', 'ink', '--source', 'history:h', '--ref', 'MK III', '--ref', '{"ref":"p1","sameOutfit":false,"strength":2}');
  const preparation = calls.filter(call => call.method === 'put_queue_recipe').at(-1).preparation;
  assert.equal(preparation.authored.i2iParams.strength, 0.7);
  assert.deepEqual(preparation.authored.preciseReferences.map(({ type, strength }) => [type, strength]), [['character_mainoutfit', 1.7], ['character', 2]]);
});

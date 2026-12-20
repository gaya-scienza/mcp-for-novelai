// nai batch preparation (src/cli-batch.mjs) with a scripted prepare callback. Offline; nothing is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { batchItems, batchNames, prepareBatch, validateNames } from '../src/cli-batch.mjs';
import { CliUsageError } from '../src/cli-spec.mjs';

const uuid = index => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const readback = (index, extra = {}) => ({ recipeId: uuid(index), recipeRevision: 1, inputHash: String(index).padStart(64, '0'), mode: 't2i', ready: true, warnings: [], ...extra });
const plan = count => ({ defaults: { mode: 't2i', steps: 28 }, items: Array.from({ length: count }, (_, index) => ({ name: `图${index}`, positivePrompt: `p${index}` })) });
const at = args => Number(args.positivePrompt.slice(1));
const usageError = pattern => error => error instanceof CliUsageError && pattern.test(error.message);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
class ToolFailure extends Error { constructor(error) { super(error.message); this.error = error; } }

test('validateNames: cross-platform stems, NFC out, duplicates ignore case and normalization', () => {
  assert.deepEqual(validateNames(['猫耳-01', 'Scene A', 'cafe\u0301', 'con-x', '字'.repeat(40)]), ['猫耳-01', 'Scene A', 'café', 'con-x', '字'.repeat(40)]);
  for (const bad of ['', 42, '\ud800', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a|b', 'a\tb', '.x', ' x', 'x ', 'x.', 'CON', 'nul.txt', 'Com1', '字'.repeat(41)])
    assert.throws(() => validateNames([bad]), CliUsageError, JSON.stringify(bad));
  for (const pair of [['Cat', 'cat'], ['café', 'cafe\u0301'], ['ＡＢ', 'ab']]) assert.throws(() => validateNames(pair), usageError(/repeats item 0/));
});

test('prepareBatch: plan checks before any call', async () => {
  let calls = 0;
  const prepare = async () => { calls++; return readback(0); };
  await assert.rejects(prepareBatch({ ...plan(1), count: 3 }, prepare), usageError(/defaults and items/));
  for (const jobs of [0, 9, 1.5]) await assert.rejects(prepareBatch(plan(1), prepare, jobs), usageError(/jobs/));
  for (const key of ['preview', 'recipeId', 'expectedRevision', 'canvas', 'seeds']) {
    await assert.rejects(prepareBatch({ items: [{ name: 'a', mode: 't2i', [key]: 1 }] }, prepare), usageError(new RegExp(key)));
    await assert.rejects(prepareBatch({ defaults: { mode: 't2i', [key]: 1 }, items: [{ name: 'a' }] }, prepare), usageError(new RegExp(key)));
  }
  await assert.rejects(prepareBatch({ items: [{ name: 'a', mode: 't2i' }, { name: 'b', mode: 'i2i' }] }, prepare), usageError(/one mode/));
  await assert.rejects(prepareBatch({ items: [{ name: 'a' }] }, prepare), usageError(/one mode/));
  await assert.rejects(prepareBatch({ defaults: { name: 'x' }, items: [{ name: 'a' }] }, prepare), usageError(/without name/));
  await assert.rejects(prepareBatch({ items: [] }, prepare), usageError(/1–200/));
  await assert.rejects(prepareBatch(plan(201), prepare), usageError(/1–200/));
  await assert.rejects(prepareBatch({ items: [{ name: 'a', mode: 't2i' }, { name: 'A', mode: 't2i' }] }, prepare), usageError(/repeats/));
  assert.equal(calls, 0);
});

test('prepareBatch: bounded concurrency, input order, receipts and named warnings', async () => {
  let active = 0, peak = 0;
  const calls = [];
  const result = await prepareBatch(plan(7), async args => {
    active++; peak = Math.max(peak, active); calls.push(args);
    await delay((7 - at(args)) * 3);
    active--;
    return readback(at(args), at(args) === 2 ? { warnings: [{ code: 'w', message: 'm' }] } : {});
  }, 3);
  assert.equal(peak, 3);
  assert.equal(result.ready, true);
  assert.equal(result.mode, 't2i');
  assert.deepEqual(result.items.map(item => item.name), ['图0', '图1', '图2', '图3', '图4', '图5', '图6']);
  assert.deepEqual(result.items[4], { name: '图4', recipeId: uuid(4), recipeRevision: 1, inputHash: '4'.padStart(64, '0'), mode: 't2i', ready: true });
  assert.deepEqual(result.warnings, [{ name: '图2', code: 'w', message: 'm' }]);
  assert.deepEqual(calls.find(args => at(args) === 0), { mode: 't2i', steps: 28, positivePrompt: 'p0' });
});

test('prepareBatch: a failure stops new work, awaits running items, keeps the ToolFailure and names the item', async () => {
  const started = [], finished = [];
  const error = await prepareBatch(plan(10), async args => {
    started.push(at(args));
    if (at(args) === 1) { await delay(5); throw new ToolFailure({ code: 'invalid_arguments', message: 'Missing width.', details: { reason: 'missing_fields' } }); }
    await delay(30);
    finished.push(at(args));
    return readback(at(args));
  }, 3).then(() => null, caught => caught);
  assert.ok(error instanceof ToolFailure);
  assert.equal(error.error.code, 'invalid_arguments');
  assert.deepEqual(error.error.details, { reason: 'missing_fields' });
  assert.deepEqual(error.error.batchItem, { index: 1, name: '图1' });
  assert.equal(error.error.message, 'Batch item 1 ("图1"): Missing width.');
  assert.deepEqual(started.sort(), [0, 1, 2]);
  assert.deepEqual(finished.sort(), [0, 2]);
  // The first failure is the one thrown.
  const first = await prepareBatch(plan(3), async args => { await delay(at(args) * 5); throw new ToolFailure({ code: `e${at(args)}`, message: 'x' }); }, 3).then(() => null, caught => caught);
  assert.equal(first.error.code, 'e0');
});

test('prepareBatch: any blocked item yields no enqueue list', async () => {
  const readiness = { status: 'blocked', issues: [{ code: 'source_missing' }] };
  const result = await prepareBatch(plan(3), async args => at(args) === 1 ? readback(1, { ready: false, readiness, next: 'fix it', warnings: [{ code: 'x', message: 'y' }] }) : readback(at(args)), 2);
  assert.deepEqual(result, { ready: false, mode: 't2i', blocked: [{ name: '图1', recipeId: uuid(1), recipeRevision: 1, readiness, next: 'fix it' }], warnings: [{ name: '图1', code: 'x', message: 'y' }] });
});

test('batchItems: unnamed items are numbered by position, padded to the longest number, never onto a written name', () => {
  const names = items => batchItems({ defaults: { mode: 't2i' }, items }).names;
  assert.deepEqual(names([{}, {}, {}]), ['01', '02', '03']);
  assert.deepEqual(names([{}, { name: 'cover' }, {}]), ['01', 'cover', '03']);
  assert.deepEqual(names([{}, { name: '03' }, {}, {}]), ['01', '03', '04', '05']);
  assert.deepEqual(names([{ name: '０１' }, {}]), ['０１', '02'], 'written names are compared as validateNames compares them');
  assert.deepEqual(names(Array.from({ length: 100 }, () => ({}))).slice(0, 2), ['001', '002']);
  // A written name pushing the last number past the width widens every number.
  const pushed = names([...Array.from({ length: 98 }, () => ({})), { name: '99' }, {}]);
  assert.deepEqual([pushed[0], pushed[98], pushed[99]], ['001', '99', '100']);
  for (const bad of [null, '', 'a/b', 3]) assert.throws(() => names([{}, { name: bad }]), CliUsageError, JSON.stringify(bad));
  assert.throws(() => names([{ name: 'a' }, { name: 'A' }]), usageError(/repeats/));
});

test('prepareBatch: numbered names reach the receipt', async () => {
  const result = await prepareBatch({ defaults: { mode: 't2i' }, items: [{ positivePrompt: 'p0' }, { positivePrompt: 'p1' }] }, async args => readback(at(args)));
  assert.deepEqual(result.items.map(item => item.name), ['01', '02']);
});

test('count: per item or from defaults, prepared once without it, back on the receipt; bounded and single for upscale/director', async () => {
  const calls = [];
  const result = await prepareBatch({ defaults: { mode: 't2i', count: 2 }, items: [{ name: 'a', positivePrompt: 'p0' }, { name: 'b', positivePrompt: 'p1', count: 5 }, { name: 'c', positivePrompt: 'p2', count: 1 }] },
    async args => { calls.push(args); return readback(at(args)); });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(args => !Object.hasOwn(args, 'count')));
  assert.deepEqual(result.items.map(item => [item.name, item.count]), [['a', 2], ['b', 5], ['c', 1]]);
  const plain = await prepareBatch(plan(1), async args => readback(at(args)));
  assert.equal(Object.hasOwn(plain.items[0], 'count'), false, 'no count given, none written');
  assert.deepEqual(batchItems(plan(2), { count: 3 }).counts, [3, 3]);
  assert.deepEqual(batchItems({ items: [{ mode: 't2i', count: 9 }] }, { count: 1 }).counts, [1], 'the override wins');
  let none = 0;
  const prepare = async () => { none++; return readback(0); };
  for (const bad of [0, -1, 1.5, '2', 201]) await assert.rejects(prepareBatch({ items: [{ name: 'a', mode: 't2i', count: bad }] }, prepare), usageError(/count must be an integer/));
  assert.throws(() => batchItems(plan(1), { count: 0 }), usageError(/--count/));
  await assert.rejects(prepareBatch({ defaults: { mode: 't2i', count: 100 }, items: [{ name: 'a' }, { name: 'b' }, { name: 'c', count: 1 }] }, prepare), usageError(/201 images/));
  assert.throws(() => batchItems(plan(3), { count: 67 }), usageError(/201 images/));
  for (const mode of ['upscale', 'director']) {
    await assert.rejects(prepareBatch({ items: [{ name: 'a', mode, count: 2 }] }, prepare), usageError(/count must be 1/));
    assert.deepEqual(batchItems({ items: [{ mode, count: 1 }] }).counts, [1]);
  }
  assert.equal(none, 0);
});

test('batchNames: queue-order stems, single images keep their names, numbers skip written names', () => {
  assert.deepEqual(batchNames([{ name: 'image', count: 4 }]), ['image-01', 'image-02', 'image-03', 'image-04']);
  assert.deepEqual(batchNames([{ name: 'a' }, { name: 'b', count: 1 }]), ['a', 'b']);
  assert.deepEqual(batchNames([{ name: 'a', count: 2 }, { name: 'b' }, { name: 'c', count: 2 }]), ['a-01', 'a-02', 'b', 'c-01', 'c-02']);
  assert.deepEqual(batchNames([{ name: 'a', count: 2 }, { name: 'A-01' }]), ['a-02', 'a-03', 'A-01']);
  assert.deepEqual(batchNames([{ name: 'a', count: 2 }, { name: 'a-01', count: 2 }]), ['a-02', 'a-03', 'a-01-01', 'a-01-02'], 'a written stem is never an output too');
  assert.deepEqual(batchNames([{ name: 'x', count: 100 }]).slice(0, 2), ['x-001', 'x-002']);
  const long = '字'.repeat(40);
  assert.deepEqual(batchNames([{ name: long, count: 2 }]), [`${long}-01`, `${long}-02`]);
});

test('batchNames: an unchecked receipt is refused before any expansion', () => {
  assert.throws(() => batchNames([{ name: 'a' }, { name: 'A', count: 2 }]), usageError(/repeats/));
  for (const bad of [[{ name: '../x', count: 2 }], [{ name: 'a/b' }], [{ count: 2 }]]) assert.throws(() => batchNames(bad), CliUsageError);
  for (const count of [0, 1.5, '3', 1e9]) assert.throws(() => batchNames([{ name: 'a', count }]), usageError(/count must be an integer/));
  assert.throws(() => batchNames([{ name: 'a', count: 150 }, { name: 'b', count: 51 }]), usageError(/201 images/));
  for (const bad of [[], {}, null, [null], Array.from({ length: 201 }, (_, i) => ({ name: `n${i}` }))]) assert.throws(() => batchNames(bad), usageError(/named receipt/));
});

test('batchItems: mods merge per module id, the item winning; no mods key when neither layer switches one; a malformed layer is refused', async () => {
  const { recipes } = batchItems({ defaults: { mode: 't2i', mods: { rim: false, glow: true } }, items: [{ name: 'a' }, { name: 'b', mods: { glow: false, halo: true } }] });
  assert.deepEqual(recipes.map(recipe => recipe.mods), [{ rim: false, glow: true }, { rim: false, glow: false, halo: true }]);
  assert.equal(Object.hasOwn(batchItems({ defaults: { mode: 't2i', mods: {} }, items: [{ name: 'a' }] }).recipes[0], 'mods'), false);
  assert.equal(Object.hasOwn(batchItems({ items: [{ name: 'a', mode: 't2i' }] }).recipes[0], 'mods'), false);
  assert.throws(() => batchItems({ items: [{ name: 'a', mode: 't2i', mods: { rim: 1 } }] }), usageError(/Item 0 \("a"\): mods must be an object/));
  assert.throws(() => batchItems({ defaults: { mode: 't2i', mods: 'rim' }, items: [{ name: 'a' }] }), usageError(/mods must be an object/));
  // prepareBatch sends each item its merged switches.
  const sent = [];
  await prepareBatch({ defaults: { mode: 't2i', mods: { rim: false } }, items: [{ name: 'a', positivePrompt: 'p0', mods: { rim: true } }] }, async args => { sent.push(args); return readback(0); });
  assert.deepEqual(sent[0].mods, { rim: true });
});

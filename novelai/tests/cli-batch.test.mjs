// nai batch preparation (src/cli-batch.mjs) with a scripted prepare callback. Offline; nothing is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { batchItems, prepareBatch, validateNames } from '../src/cli-batch.mjs';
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
  for (const key of ['preview', 'recipeId', 'expectedRevision', 'canvas', 'count', 'seeds']) {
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

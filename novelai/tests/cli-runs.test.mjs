// nai generate run records (src/cli-runs.mjs) with scripted prepare/enqueue callbacks and a fake idempotent host.
// Offline; every record lives in a temporary folder that the test removes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RunRecordError, runFiles, runGeneration } from '../src/cli-runs.mjs';
import { CliUsageError } from '../src/cli-spec.mjs';

const MODULE = pathToFileURL(fileURLToPath(new URL('../src/cli-runs.mjs', import.meta.url))).href;
const KEY = 'secret-key-你好';
const PROMPT = 'masterpiece, 1girl, very-secret-prompt';
const intent = (extra = {}) => ({ draft: { mode: 't2i', positivePrompt: PROMPT, steps: 28 }, group: 'g', prefix: 'p', ...extra });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const code = value => error => error?.code === value;

async function withDir(run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nai-runs-'));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** prepare() returning distinct recipe ids per call, so the frozen one is recognisable. */
function preparer({ warnings = [], wait = 0 } = {}) {
  const fn = async () => {
    const call = ++fn.calls;
    if (wait) await delay(wait);
    return { items: [{ name: 'a', recipeId: `recipe-${call}`, recipeRevision: 1, inputHash: 'h'.repeat(64) }], warnings, group: 'g', prefix: 'p', styles: [{ id: 'style-1', name: '默认', revision: 3 }] };
  };
  fn.calls = 0;
  return fn;
}

/** A host that pays once per key and answers every repeat with the same batch (receipts differ by attempt). */
function host({ wait = 0 } = {}) {
  const batches = new Map();
  const enqueue = async (prepared, key) => {
    enqueue.calls++; enqueue.seen.push(prepared);
    if (wait) await delay(wait);
    if (!batches.has(key)) { batches.set(key, `batch-${batches.size + 1}`); enqueue.paid++; }
    return { batchId: batches.get(key), attempt: enqueue.calls };
  };
  Object.assign(enqueue, { calls: 0, paid: 0, seen: [] });
  return enqueue;
}

const runsLeft = async dir => (await readdir(path.join(dir, 'runs'))).sort();

test('runGeneration: freezes prepare and receipt; a retry reuses both without calling either', async () => withDir(async cliDir => {
  const prepare = preparer(), enqueue = host();
  const first = await runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue });
  assert.equal(first.receipt.batchId, 'batch-1');
  assert.deepEqual(first.prepared.styles, [{ id: 'style-1', name: '默认', revision: 3 }]);
  assert.deepEqual([first.resumed, first.reused, prepare.calls, enqueue.calls], [false, false, 1, 1]);

  // Same intent with keys in another order; a prepare that would now resolve other default styles is never called.
  const reordered = { prefix: 'p', group: 'g', draft: { steps: 28, positivePrompt: PROMPT, mode: 't2i' }, unset: undefined };
  const again = await runGeneration({ cliDir, key: KEY, intent: reordered, prepare: () => assert.fail('prepare again'), enqueue: () => assert.fail('enqueue again') });
  assert.deepEqual(again, { prepared: first.prepared, receipt: first.receipt, resumed: true, reused: true });
  const resumed = await runGeneration({ cliDir, key: KEY, prepare: () => assert.fail(), enqueue: () => assert.fail() });
  assert.deepEqual(resumed.receipt, first.receipt);

  const files = runFiles(cliDir, KEY);
  assert.deepEqual(await runsLeft(cliDir), [path.basename(files.record), path.basename(files.receipt)]);
  const stored = (await readFile(files.record, 'utf8')) + (await readFile(files.receipt, 'utf8'));
  assert.ok(!stored.includes(KEY) && !stored.includes('secret') && !stored.includes(PROMPT));
  if (process.platform !== 'win32') for (const [file, mode] of [[files.dir, 0o700], [files.record, 0o600], [files.receipt, 0o600]])
    assert.equal((await stat(file)).mode & 0o777, mode);
}));

test('runGeneration: a different intent for the key is refused; resume needs a record; bad keys are usage errors', async () => withDir(async cliDir => {
  await assert.rejects(runGeneration({ cliDir, key: KEY, prepare: () => assert.fail(), enqueue: () => assert.fail() }), error => error instanceof CliUsageError && error.code === 'run_not_found');
  await runGeneration({ cliDir, key: KEY, intent: intent(), prepare: preparer(), enqueue: host() });
  for (const other of [intent({ group: 'h' }), intent({ draft: { mode: 't2i', positivePrompt: PROMPT, steps: 29 } }), intent({ seed: 1 })])
    await assert.rejects(runGeneration({ cliDir, key: KEY, intent: other, prepare: () => assert.fail(), enqueue: () => assert.fail() }), error => error instanceof CliUsageError && error.code === 'run_key_conflict');
  for (const key of ['', '  ', 42, 'x'.repeat(121), 'bad\nkey', '\ud800'])
    await assert.rejects(runGeneration({ cliDir, key, intent: intent(), prepare: () => assert.fail(), enqueue: () => assert.fail() }), CliUsageError);
  await assert.rejects(runGeneration({ cliDir: 'relative', key: KEY, intent: intent(), prepare: () => assert.fail(), enqueue: () => assert.fail() }), TypeError);
  // The key is hashed into the file name: path characters stay inside runs/.
  await runGeneration({ cliDir, key: '../../escape', intent: intent(), prepare: preparer(), enqueue: host() });
  assert.equal((await runsLeft(cliDir)).length, 4);
}));

test('runGeneration: warnings are frozen and reported, never hold enqueue back', async () => withDir(async cliDir => {
  const warning = { name: 'a', code: 'w', message: 'check' };
  const prepare = preparer({ warnings: [warning] }), enqueue = host();
  const first = await runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue });
  assert.deepEqual([first.receipt.batchId, first.reused, first.prepared.warnings, enqueue.calls], ['batch-1', false, [warning], 1]);
  const again = await runGeneration({ cliDir, key: KEY, prepare, enqueue });
  assert.deepEqual([again.reused, again.prepared.warnings, prepare.calls, enqueue.calls], [true, [warning], 1, 1]);
}));

test('runGeneration: an orphan receipt is reported as damage and never paired with a request', async () => withDir(async cliDir => {
  const files = runFiles(cliDir, KEY);
  await mkdir(files.dir);
  await writeFile(files.receipt, JSON.stringify({ format: 'nai-run-receipt/1', enqueuedAt: new Date().toISOString(), receipt: { batchId: 'batch-old' } }));
  for (const request of [intent(), undefined])
    await assert.rejects(runGeneration({ cliDir, key: KEY, intent: request, prepare: () => assert.fail('prepare'), enqueue: () => assert.fail('enqueue') }),
      error => error instanceof RunRecordError && error.code === 'run_record_corrupt');
  assert.deepEqual(await runsLeft(cliDir), [path.basename(files.receipt)]);
}));

test('runGeneration: crash points before and after the host pays', async () => withDir(async cliDir => {
  // prepare fails: nothing is frozen, the retry prepares.
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare: async () => { throw new Error('prepare crashed'); }, enqueue: host() }), /prepare crashed/);
  const enqueue = host(), prepare = preparer();
  // enqueue fails before the host saw it, then after the host paid but before the reply arrived.
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue: async () => { throw new Error('offline'); } }), /offline/);
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue: async (...args) => { await enqueue(...args); throw new Error('reply lost'); } }), /reply lost/);
  const done = await runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue });
  assert.deepEqual([prepare.calls, enqueue.paid, done.receipt.batchId, done.resumed], [1, 1, 'batch-1', true]);
  assert.ok(enqueue.seen.every(prepared => prepared.items[0].recipeId === 'recipe-1'));
}));

test('runGeneration: write failures carry stable codes; after enqueue the receipt is reported and the retry recovers', async () => withDir(async cliDir => {
  const files = runFiles(cliDir, KEY), enqueue = host();
  // The record cannot be written: nothing is enqueued.
  await writeFile(path.join(cliDir, 'runs'), 'not a folder');
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare: preparer(), enqueue }), error => error instanceof RunRecordError && error.code === 'run_record_unwritable' && error.receipt === undefined);
  assert.equal(enqueue.calls, 0);
  await rm(path.join(cliDir, 'runs'));

  // An unreadable receipt prevents a new run even before preparation.
  const prepare = preparer();
  await mkdir(path.join(cliDir, 'runs'));
  await mkdir(files.receipt);
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue }), error => error instanceof RunRecordError && error.code === 'run_record_unreadable');
  assert.equal(enqueue.calls, 0);
  await rmdir(files.receipt);
  assert.equal(prepare.calls, 0);
  // The receipt cannot be frozen after enqueue (a folder takes its name): the error names the paid batch, the record stays.
  const writeFailure = async (...args) => { const receipt = await enqueue(...args); await mkdir(files.receipt); return receipt; };
  await assert.rejects(runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue: writeFailure }), error => error instanceof RunRecordError && error.code === 'run_record_failed' && error.receipt.batchId === 'batch-1' && /batch-1/.test(error.message));
  assert.equal(JSON.parse(await readFile(files.record, 'utf8')).prepared.items[0].recipeId, 'recipe-1');
  await rmdir(files.receipt);
  const done = await runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue });
  assert.deepEqual([done.receipt.batchId, done.reused, prepare.calls, enqueue.paid], ['batch-1', false, 1, 1]);
  assert.deepEqual(await runsLeft(cliDir), [path.basename(files.record), path.basename(files.receipt)]);

  // A damaged record is reported, not replaced.
  const other = runFiles(cliDir, 'damaged');
  await writeFile(other.record, '{"format":');
  await assert.rejects(runGeneration({ cliDir, key: 'damaged', intent: intent(), prepare: () => assert.fail(), enqueue: () => assert.fail() }), code('run_record_corrupt'));
}));

test('runGeneration: concurrent callers with one key share the first record and the first receipt', async () => withDir(async cliDir => {
  const prepare = preparer({ wait: 5 }), enqueue = host({ wait: 5 });
  const results = await Promise.all(Array.from({ length: 8 }, () => runGeneration({ cliDir, key: KEY, intent: intent(), prepare, enqueue })));
  const frozen = JSON.parse(await readFile(runFiles(cliDir, KEY).receipt, 'utf8')).receipt;
  for (const result of results) {
    assert.deepEqual(result.prepared, results[0].prepared);
    assert.deepEqual(result.receipt, frozen);
  }
  assert.equal(enqueue.paid, 1);
  assert.ok(enqueue.seen.every(prepared => prepared.items[0].recipeId === results[0].prepared.items[0].recipeId));
  assert.equal((await runsLeft(cliDir)).length, 2);

  // Different intents racing for one key: the first record wins, the others are conflicts.
  const settled = await Promise.allSettled(['x', 'y', 'z'].map(group => runGeneration({ cliDir, key: 'race', intent: intent({ group }), prepare: preparer({ wait: 5 }), enqueue })));
  assert.equal(settled.filter(entry => entry.status === 'fulfilled').length, 1);
  assert.ok(settled.filter(entry => entry.status === 'rejected').every(entry => entry.reason.code === 'run_key_conflict'));
}));

test('runGeneration: concurrent processes with one key agree on one record and one receipt', async () => withDir(async cliDir => {
  // Each child prepares its own recipe and gets its own receipt; all must report the frozen ones.
  const script = `
    import { runGeneration } from ${JSON.stringify(MODULE)};
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const result = await runGeneration({ cliDir: process.env.RUN_DIR, key: 'shared', intent: { draft: 'd' },
      prepare: async () => { await wait(20); return { items: [{ name: 'a', recipeId: 'r-' + process.pid }], warnings: [] }; },
      enqueue: async () => { await wait(20); return { batchId: 'b-' + process.pid }; } });
    process.stdout.write(JSON.stringify(result));`;
  const child = () => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, RUN_DIR: cliDir }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; proc.stdout.on('data', chunk => { out += chunk; });
    proc.on('error', reject);
    proc.on('exit', status => status === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exited ${status}`)));
  });
  const results = await Promise.all(Array.from({ length: 4 }, child));
  const files = runFiles(cliDir, 'shared');
  const record = JSON.parse(await readFile(files.record, 'utf8')), receipt = JSON.parse(await readFile(files.receipt, 'utf8'));
  for (const result of results) {
    assert.deepEqual(result.prepared, record.prepared);
    assert.deepEqual(result.receipt, receipt.receipt);
  }
  assert.equal((await runsLeft(cliDir)).length, 2);
}));

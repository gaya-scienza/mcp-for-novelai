// exportBatch: names by itemIndex (gaps do not shift), suffixes for several results, failures kept, manifest without
// prompts or paths, and a ZIP of exactly this export's files. Run alone with:
//   node --test --import ./tests/isolate-data-dir.mjs tests/cli-export.test.mjs
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { exportBatch } from '../src/cli-export.mjs';

const roots = [];
after(() => Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))));
async function folder() { const root = await mkdtemp(path.join(tmpdir(), 'nai-export-')); roots.push(root); return path.join(root, 'out'); }

const png = label => ({ mimeType: 'image/png', data: Buffer.from(`\x89PNG-${label}`).toString('base64') });
const fetchFrom = (overrides = {}) => async row => overrides[`${row.itemIndex}:${row.index ?? 0}`]?.() ?? png(`${row.itemIndex}:${row.index ?? 0}`);

/** The entries of a ZIP from its central directory: [{name, method, size}]. */
function zipEntries(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end of central directory');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50);
    const method = buffer.readUInt16LE(at + 10), size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28), extra = buffer.readUInt16LE(at + 30), comment = buffer.readUInt16LE(at + 32);
    entries.push({ name: buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8'), method, size });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

test('names follow itemIndex, gaps do not shift, several results get suffixes, the manifest maps them', async () => {
  const directory = await folder();
  const batch = {
    batchId: 'b1', status: 'partial', count: 4,
    results: [
      { itemIndex: 2, historyId: 'h2', actualSeed: 22, fileName: 'x.png', file: 'secret/path/x.png', prompt: 'never' },
      { itemIndex: 0, historyId: 'h0', actualSeed: 0, dir: '/private/src' },
      { itemIndex: 3, index: 1, historyId: 'h31', actualSeed: 31 },
      { itemIndex: 3, historyId: 'h30', actualSeed: 30 },
    ],
    items: [{ itemIndex: 1, status: 'failed', error: 'upstream_error' }],
  };
  const out = await exportBatch(batch, { directory, zip: false, fetchImage: fetchFrom() });
  assert.deepEqual(out, { directory, manifest: path.join(directory, 'manifest.json'), exported: 4, errors: [] });
  assert.deepEqual((await readdir(directory)).sort(), ['item-001.png', 'item-003.png', 'item-004-1.png', 'item-004-2.png', 'manifest.json']);
  assert.equal(await readFile(path.join(directory, 'item-004-2.png'), 'utf8'), '\x89PNG-3:1');
  const manifest = JSON.parse(await readFile(out.manifest, 'utf8'));
  assert.equal(manifest.batchId, 'b1'); assert.equal(manifest.status, 'partial');
  assert.deepEqual(manifest.results.map(({ itemIndex, index, historyId, actualSeed, file }) => ({ itemIndex, index, historyId, actualSeed, file })), [
    { itemIndex: 0, index: 0, historyId: 'h0', actualSeed: 0, file: 'item-001.png' },
    { itemIndex: 2, index: 0, historyId: 'h2', actualSeed: 22, file: 'item-003.png' },
    { itemIndex: 3, index: 0, historyId: 'h30', actualSeed: 30, file: 'item-004-1.png' },
    { itemIndex: 3, index: 1, historyId: 'h31', actualSeed: 31, file: 'item-004-2.png' },
  ]);
  assert.deepEqual(manifest.items, [{ itemIndex: 1, status: 'failed', error: 'upstream_error' }]);
  const text = await readFile(out.manifest, 'utf8');
  for (const leak of ['never', 'secret', '/private/src', 'x.png']) assert.ok(!text.includes(leak), leak);
});

test('given names are used per itemIndex and collisions from suffixes never overwrite', async () => {
  const directory = await folder();
  const batch = { batchId: 'b2', status: 'succeeded', results: [{ itemIndex: 0 }, { itemIndex: 0, index: 1 }, { itemIndex: 1 }, { itemIndex: 2 }] };
  // item 0 with two results wants a-1, a-2; item 1 is literally named "a-2" (a plain name wins), item 2 "Manifest" (Manifest.png beside manifest.json).
  const out = await exportBatch(batch, { directory, names: ['a', 'a-2', 'Manifest'], fetchImage: fetchFrom() });
  assert.equal(out.exported, 4);
  const manifest = JSON.parse(await readFile(out.manifest, 'utf8'));
  const files = manifest.results.map(result => result.file);
  assert.equal(new Set(files.map(file => file.toLowerCase())).size, 4);
  assert.deepEqual(files, ['a-1.png', 'a-2-2.png', 'a-2.png', 'Manifest.png']);
  assert.equal(await readFile(path.join(directory, 'a-2-2.png'), 'utf8'), '\x89PNG-0:1');
  assert.equal(await readFile(path.join(directory, 'a-2.png'), 'utf8'), '\x89PNG-1:0');
  assert.ok((await readdir(directory)).includes('manifest.json'));
});

test('failures keep their code (a tool error too), only the code goes into the manifest, at most 3 fetches at once', async () => {
  const directory = await folder();
  const results = Array.from({ length: 9 }, (_, itemIndex) => ({ itemIndex, historyId: `h${itemIndex}` }));
  let active = 0, peak = 0;
  const fetchImage = async row => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    // A ToolFailure: the tool's error object under .error.
    if (row.itemIndex === 4) throw Object.assign(new Error('/secret/path gone'), { error: { code: 'not_found', message: '/secret/path gone' } });
    if (row.itemIndex === 6) return { mimeType: 'image/tiff', data: 'AA==' };
    return png(row.itemIndex);
  };
  const out = await exportBatch({ batchId: 'b3', status: 'partial', results }, { directory, zip: true, fetchImage });
  assert.equal(peak, 3);
  assert.equal(out.exported, 7);
  assert.deepEqual(out.errors, [
    { itemIndex: 4, index: 0, code: 'not_found', message: '/secret/path gone' },
    { itemIndex: 6, index: 0, code: 'invalid_image', message: 'Item 6 result 0: an image of type "image/tiff" cannot be saved.' },
  ]);
  const text = await readFile(out.manifest, 'utf8');
  assert.ok(!text.includes('secret'));
  const manifest = JSON.parse(text);
  assert.equal(manifest.failed, 2);
  assert.deepEqual(manifest.results.find(result => result.itemIndex === 4), { itemIndex: 4, index: 0, historyId: 'h4', error: 'not_found' });
  assert.equal(zipEntries(await readFile(out.archive)).length, 8);
});

test('an aborted signal starts no further image and writes neither manifest nor zip', async () => {
  const directory = await folder();
  const controller = new AbortController();
  let calls = 0;
  const fetchImage = async row => { calls++; await new Promise(resolve => setTimeout(resolve, 5)); if (row.itemIndex === 0) controller.abort(new Error('stop')); return png(row.itemIndex); };
  const results = Array.from({ length: 8 }, (_, itemIndex) => ({ itemIndex }));
  await assert.rejects(exportBatch({ batchId: 'b7', results }, { directory, zip: true, fetchImage, signal: controller.signal }), /stop/);
  assert.equal(calls, 3);
  const left = await readdir(directory);
  assert.ok(!left.includes('manifest.json'));
  assert.ok(!(await readdir(path.dirname(directory))).includes('out.zip'));
});

test('zip holds only this export (stored), next to the folder', async () => {
  const directory = await folder();
  await exportBatch({ batchId: 'old', results: [{ itemIndex: 5 }] }, { directory, fetchImage: fetchFrom() });
  await writeFile(path.join(directory, 'notes.txt'), 'other');
  const out = await exportBatch({ batchId: 'b4', status: 'succeeded', results: [{ itemIndex: 0 }, { itemIndex: 1 }] },
    { directory, zip: true, fetchImage: async row => row.itemIndex ? { mimeType: 'image/jpeg', data: Buffer.from('jpg').toString('base64') } : png(0) });
  assert.equal(out.archive, `${directory}.zip`);
  const entries = zipEntries(await readFile(out.archive));
  assert.deepEqual(entries.map(entry => entry.name), ['out/item-001.png', 'out/item-002.jpg', 'out/manifest.json']);
  assert.ok(entries.every(entry => entry.method === 0));
  assert.equal(entries[1].size, 3);
  assert.ok(!(await readdir(path.dirname(directory))).some(name => name.endsWith('.tmp')));
});

test('an empty partial batch still writes a manifest', async () => {
  const directory = await folder();
  const out = await exportBatch({ batchId: 'b5', status: 'partial', items: [{ itemIndex: 0, status: 'unknown' }] }, { directory, zip: true, fetchImage: fetchFrom() });
  assert.equal(out.exported, 0);
  assert.deepEqual(zipEntries(await readFile(out.archive)).map(entry => entry.name), ['out/manifest.json']);
});

const gif = { mimeType: 'image/gif', data: Buffer.from('GIF89a-raw').toString('base64') };

test('file: the one original as is, no manifest or folder; never a dropped image or a transcode', async () => {
  const root = path.dirname(await folder());
  const file = path.join(root, 'deep', 'one.gif');
  const out = await exportBatch({ batchId: 'f1', status: 'succeeded', results: [{ itemIndex: 0 }] }, { file, fetchImage: async () => gif });
  assert.deepEqual(out, { file, exported: 1, errors: [] });
  assert.equal(await readFile(file, 'utf8'), 'GIF89a-raw');
  assert.deepEqual(await readdir(path.join(root, 'deep')), ['one.gif']);
  let fetched = 0;
  const count = async () => { fetched++; return gif; };
  await assert.rejects(exportBatch({ results: [{ itemIndex: 0 }, { itemIndex: 1 }] }, { file: path.join(root, 'two.gif'), fetchImage: count }), { code: 'output_unavailable' });
  await assert.rejects(exportBatch({ results: [] }, { file: path.join(root, 'none.gif'), fetchImage: count }), { code: 'output_unavailable' });
  assert.equal(fetched, 0);
  const original = await exportBatch({ results: [{ itemIndex: 0 }] }, { file: path.join(root, 'original.png'), fetchImage: async () => gif });
  assert.equal(original.file, path.join(root, 'original.gif'));
  const jpeg = path.join(root, 'photo.JPEG');
  await exportBatch({ results: [{ itemIndex: 0 }] }, { file: jpeg, fetchImage: async () => ({ mimeType: 'image/jpeg', data: 'AA==' }) });
  assert.deepEqual((await readdir(root)).sort(), ['deep', 'original.gif', 'photo.JPEG']);
});

test('archive: only the ZIP (manifest and originals under its stem), nothing staged left behind', async () => {
  const root = path.dirname(await folder());
  const archive = path.join(root, 'new', 'set.zip');
  const out = await exportBatch({ batchId: 'a1', status: 'partial', results: [{ itemIndex: 0 }, { itemIndex: 1 }] },
    { archive, names: ['cover'], fetchImage: fetchFrom({ '1:0': () => { throw Object.assign(new Error('gone'), { code: 'not_found' }); } }) });
  assert.deepEqual(out, { archive, exported: 1, errors: [{ itemIndex: 1, index: 0, code: 'not_found', message: 'gone' }] });
  assert.deepEqual(zipEntries(await readFile(archive)).map(entry => entry.name), ['set/cover.png', 'set/manifest.json']);
  assert.deepEqual(await readdir(path.join(root, 'new')), ['set.zip']);
});

test('archive: an abort or a write failure leaves no archive and no staging', async () => {
  const root = path.dirname(await folder());
  const controller = new AbortController();
  const archive = path.join(root, 'stop.zip');
  await assert.rejects(exportBatch({ results: [{ itemIndex: 0 }] }, { archive, signal: controller.signal,
    fetchImage: async () => { controller.abort(new Error('stop')); return png(0); } }), /stop/);
  assert.deepEqual(await readdir(root), []);
  const taken = path.join(root, 'taken.zip');
  await mkdir(path.join(taken, 'inside'), { recursive: true });
  await assert.rejects(exportBatch({ results: [{ itemIndex: 0 }] }, { archive: taken, fetchImage: fetchFrom() }), { code: 'output_unavailable' });
  assert.deepEqual(await readdir(root), ['taken.zip']);
  await assert.rejects(exportBatch({ results: [] }, { archive: path.join(root, 'x.tar'), fetchImage: fetchFrom() }), { code: 'output_unavailable' });
  await assert.rejects(exportBatch({ results: [] }, { archive, file: path.join(root, 'a.png'), fetchImage: fetchFrom() }), TypeError);
  assert.deepEqual(await readdir(root), ['taken.zip']);
});

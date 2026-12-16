import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { it, expect, afterEach } from 'vitest';
import { createInputStaging, inputBlobPath, pinInput, collectInputBlobs, readInput, writeInput } from './input-media-store';
import { probeInput } from './input-image';

const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const root = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'input-media-')); temp.push(dir); return path.join(dir, 'library', 'input-blobs'); };
const png = (background = '#f66') => sharp({ create: { width: 128, height: 100, channels: 3, background } }).png().toBuffer();

it('shares identical staged bytes, binds every ticket, expires them and never accepts animated or malformed images', async () => {
  const bytes = await png(), data = bytes.toString('base64');
  let now = 0;
  const pool = createInputStaging({ ttl: 1000, bytes: bytes.length, tickets: 10 }, () => now);
  const a = await pool.stage({ data }), b = await pool.stage({ data });
  expect(a).toMatchObject({ width: 128, height: 100, byteLength: bytes.length, mimeType: 'image/png' });
  expect(a.ticket).not.toBe(b.ticket);
  expect(pool.claim(a).bytes).toBe(pool.claim(b).bytes);
  expect(() => pool.claim({ ...b, sha256: '0'.repeat(64) })).toThrow();
  await expect(pool.stage({ data: (await png('blue')).toString('base64') })).rejects.toMatchObject({ code: 'image_busy' });
  now = 1001;
  expect(() => pool.claim(a)).toThrow(/expired/);
  await expect(pool.stage({ data: data + '!' })).rejects.toMatchObject({ code: 'invalid_image' });
  const rotated = await sharp(bytes).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  await expect(createInputStaging().stage({ data: rotated.toString('base64') })).resolves.toMatchObject({ width: 128, height: 100, orientation: 6 });
  await expect(probeInput(bytes, { maxPixels: 100 })).rejects.toMatchObject({ code: 'invalid_image' });
  await expect(probeInput(bytes.subarray(0, 60))).rejects.toMatchObject({ code: 'invalid_image' });
  await expect(probeInput(await sharp(bytes).gif().toBuffer())).rejects.toMatchObject({ code: 'unsupported_image' });
});

it('publishes once, verifies even an existing file and refuses an alias in a shard', async () => {
  const dir = root(), bytes = await png(), fact = await probeInput(bytes);
  const file = inputBlobPath(fact, dir);
  expect(file).toBe(path.join(dir, 'sha256', fact.sha256.slice(0, 2), `${fact.sha256}.png`));
  writeInput(fact, bytes, dir);
  const before = fs.statSync(file);
  writeInput(fact, bytes, dir);
  expect(fs.statSync(file).ino).toBe(before.ino);
  expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  expect(readInput(fact, dir)).toEqual(bytes);
  fs.writeFileSync(file, Buffer.alloc(bytes.length));
  expect(() => readInput(fact, dir)).toThrow(/digest/);
  expect(() => writeInput(fact, bytes, dir)).toThrow(/digest/);
  fs.unlinkSync(file);
  fs.rmdirSync(path.dirname(file));
  fs.symlinkSync(dir, path.dirname(file), 'junction');
  expect(() => writeInput(fact, bytes, dir)).toThrow(/directory/);
});

it('sweeps only after all marks succeeded, all pins released and 24 hours elapsed', async () => {
  const dir = root(), bytes = await png(), fact = await probeInput(bytes), file = inputBlobPath(fact, dir);
  writeInput(fact, bytes, dir);
  const old = fs.statSync(file).mtimeMs + 86_401_000;
  const sweep = (roots: string[] = [], live: string[] = []) => collectInputBlobs(async () => roots, () => live, dir, old);
  expect(await collectInputBlobs(async () => [], () => [], dir)).toEqual({ removed: 0, skipped: false });
  expect(await collectInputBlobs(async () => { throw Error('corrupt recipe'); }, () => [], dir, old)).toEqual({ removed: 0, skipped: true });
  expect(await collectInputBlobs(async () => [], () => { throw Error('lost batch store'); }, dir, old)).toEqual({ removed: 0, skipped: true });
  expect(await sweep([fact.sha256])).toEqual({ removed: 0, skipped: false });
  expect(await sweep([], [fact.sha256])).toEqual({ removed: 0, skipped: false });
  const release1 = pinInput(fact.sha256), release2 = pinInput(fact.sha256);
  release1(); expect((await sweep()).removed).toBe(0);
  release2(); expect((await sweep()).removed).toBe(1);
  expect(fs.existsSync(file)).toBe(false);
});

/**
 * `nai` batch export: the original images of one queued batch (a read_queue answer) saved into a folder under stable
 * names, a manifest.json that maps each file back to its place in the batch, and optionally a ZIP next to the folder.
 *
 * Names follow the item, never the position in `results`: item <itemIndex> is names[itemIndex] when given, else
 * item-<itemIndex + 1, three digits>, so a missing item does not shift the others. An item with more than one result
 * (or a result other than index 0) gets <stem>-<index + 1>; a stem taken already (plain stems claim theirs first) gets a
 * further -<n>, so no image of this export overwrites another. A failed image is recorded by its code and the rest is
 * still exported; the manifest carries no prompts, paths or error messages. The ZIP holds exactly the files this export
 * wrote, stored uncompressed. An aborted `signal` stops before the next image, the manifest and the ZIP.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { CliFileError, IMAGE_EXTENSIONS, ensureImageDirectory, jsonFileText, shown, writeOutputFile } from './cli-files.mjs';

export const EXPORT_CONCURRENCY = 3;
export const MANIFEST_NAME = 'manifest.json';

const present = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null));
/** The code of a failure: a tool error (ToolFailure.error.code), a file error (CliFileError.code), else export_failed. */
const codeOf = error => [error?.error?.code, error?.code].find(code => typeof code === 'string') ?? 'export_failed';

/** The results with their file stems, in (itemIndex, index) order. */
function plan(results, names) {
  const rows = results.map(row => ({ row, itemIndex: row.itemIndex, index: row.index ?? 0 }))
    .sort((a, b) => a.itemIndex - b.itemIndex || a.index - b.index);
  const perItem = new Map();
  for (const { itemIndex } of rows) perItem.set(itemIndex, (perItem.get(itemIndex) ?? 0) + 1);
  for (const entry of rows) {
    const stem = names?.[entry.itemIndex] ?? `item-${String(entry.itemIndex + 1).padStart(3, '0')}`;
    entry.plain = perItem.get(entry.itemIndex) === 1 && entry.index === 0;
    entry.wanted = entry.plain ? stem : `${stem}-${entry.index + 1}`;
  }
  // Compared case-insensitively: the folder may be on a case-insensitive disk.
  const taken = new Set();
  const claim = entry => { if (!taken.has(entry.wanted.toLowerCase())) { entry.stem = entry.wanted; taken.add(entry.stem.toLowerCase()); } };
  rows.filter(entry => entry.plain).forEach(claim);
  rows.filter(entry => !entry.plain).forEach(claim);
  for (const entry of rows.filter(entry => !entry.stem)) {
    let n = 2; while (taken.has(`${entry.wanted}-${n}`.toLowerCase())) n++;
    entry.stem = `${entry.wanted}-${n}`; taken.add(entry.stem.toLowerCase());
  }
  return rows;
}

/** Runs `work` over `items`, at most `limit` at a time, none started after `signal` aborted; `work` keeps its own errors. */
async function eachLimited(items, limit, signal, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !signal?.aborted) await work(items[next++]);
  }));
  signal?.throwIfAborted();
}

/** Writes the ZIP beside its final place and renames it over, so `archive` is never left half written. */
async function writeArchive(archive, entries, signal) {
  const zip = new yazl.ZipFile();
  const temporary = path.join(path.dirname(archive), `.${path.basename(archive)}.${randomBytes(6).toString('hex')}.tmp`);
  // yazl reports a file it cannot read on the ZipFile, not on its output stream: end the stream with that error.
  zip.on('error', error => zip.outputStream.destroy(error));
  for (const { file, name } of entries) zip.addFile(file, name, { compress: false });
  zip.end();
  try {
    await pipeline(zip.outputStream, createWriteStream(temporary, { mode: 0o644 }), { signal });
    await rename(temporary, archive);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    if (signal?.aborted) throw signal.reason;
    throw new CliFileError('output_unavailable', `The archive ${shown(archive)} cannot be written (${error?.code ?? 'error'}).`, 'output');
  }
  return archive;
}

/**
 * Exports `batch` (a read_queue answer) into `directory` (absolute). `fetchImage(row, {signal})` returns the original
 * image of one result as {mimeType, data: base64}. Returns {directory, manifest (its path), archive? (with zip),
 * exported, errors: [{itemIndex, index, code, message}]}; an aborted `signal` rejects with its reason.
 */
export async function exportBatch(batch, { directory, zip = false, names, fetchImage, signal }) {
  signal?.throwIfAborted();
  await ensureImageDirectory(directory);
  const rows = plan(batch.results ?? [], names);
  await eachLimited(rows, EXPORT_CONCURRENCY, signal, async entry => {
    try {
      const image = await fetchImage(entry.row, { signal });
      const extension = IMAGE_EXTENSIONS[image?.mimeType];
      if (!extension) throw new CliFileError('invalid_image', `Item ${entry.itemIndex} result ${entry.index}: an image of type ${shown(image?.mimeType)} cannot be saved.`, 'output');
      const bytes = Buffer.from(image.data, 'base64');
      const name = `${entry.stem}${extension}`;
      entry.file = await writeOutputFile(path.join(directory, name), bytes);
      Object.assign(entry, { name, mimeType: image.mimeType, bytes: bytes.length });
    } catch (error) { entry.error = error; }
  });

  const saved = rows.filter(entry => entry.file);
  const failed = rows.filter(entry => entry.error);
  const manifest = present({
    batchId: batch.batchId, status: batch.status, stopReason: batch.stopReason, count: batch.count,
    exportedAt: new Date().toISOString(), exported: saved.length, failed: failed.length,
    results: rows.map(({ row, itemIndex, index, name, mimeType, bytes, error }) => present({
      itemIndex, index, historyId: row.historyId, actualSeed: row.actualSeed, file: name, mimeType, bytes, error: error && codeOf(error) })),
    items: batch.items?.map(item => present({ itemIndex: item.itemIndex, status: item.status, error: item.error })),
  });
  signal?.throwIfAborted();
  const manifestFile = await writeOutputFile(path.join(directory, MANIFEST_NAME), jsonFileText(manifest));

  const answer = { directory, manifest: manifestFile, exported: saved.length,
    errors: failed.map(({ itemIndex, index, error }) => ({ itemIndex, index, code: codeOf(error), message: String(error?.message ?? error) })) };
  if (zip) {
    signal?.throwIfAborted();
    const root = path.basename(directory);
    answer.archive = await writeArchive(`${directory}.zip`,
      [...saved.map(entry => ({ file: entry.file, name: `${root}/${entry.name}` })), { file: manifestFile, name: `${root}/${MANIFEST_NAME}` }], signal);
  }
  return answer;
}

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { InputImageFact, InputImageSlot, InputSnapshot } from '../src/types';
import { resolveDataPaths } from '../shared/runtime/data-paths.cjs';
import { activeLibraryPaths } from './library-runtime';
import type { LibraryRepository } from './library/repository';
import { hostError } from './host-error';
import { decodeInputData, inputExtensions, inputHash, inputMime, inspectInput, INPUT_LIMITS } from './input-image';

type BlobIdentity = Pick<InputImageFact, 'sha256' | 'mimeType'>;
type Binding = BlobIdentity & Pick<InputImageFact, 'byteLength'>;
const digestPattern = /^[a-f0-9]{64}$/;
const invalid = (message: string) => hostError('invalid_argument', message);
const changed = () => hostError('image_changed', 'The input image does not match its stored digest, format or length.');
export const STAGE_LIMITS = { bytes: 128 * 1024 * 1024, ttl: 10 * 60 * 1000, tickets: 4096 };

/** Tickets never leave this host process. Reusing one until expiry makes preview → put and a retried put safe. */
export function createInputStaging(limits = STAGE_LIMITS, now = Date.now) {
  const tickets = new Map<string, { expires: number; sha256: string; originalName?: string }>();
  const pool = new Map<string, { bytes: Buffer; fact: InputImageFact; refs: number }>();
  let used = 0, active = 0, timer: NodeJS.Timeout | undefined;
  function expire() {
    const time = now();
    for (const [ticket, entry] of tickets) {
      if (entry.expires > time) continue;
      tickets.delete(ticket);
      const blob = pool.get(entry.sha256)!;
      if (!--blob.refs) { used -= blob.bytes.length; pool.delete(entry.sha256); }
    }
    if (!tickets.size && timer) { clearInterval(timer); timer = undefined; }
  }
  async function stage(args: Record<string, unknown>) {
    if (Object.keys(args).some(key => !['data','originalName'].includes(key)) || (args.originalName !== undefined && (typeof args.originalName !== 'string' || args.originalName.length > 1024))) throw invalid('Provide data and an optional originalName.');
    if (active >= INPUT_LIMITS.active) throw hostError('image_busy', 'The input image decoder is busy.');
    active++;
    try {
      const bytes = decodeInputData(args.data);
      const { fact, orientation } = await inspectInput(bytes);
      expire();
      const existing = pool.get(fact.sha256);
      if (tickets.size >= limits.tickets || (!existing && used + bytes.length > limits.bytes)) throw hostError('image_busy', 'The staged input pool is full.');
      if (existing) existing.refs++;
      else { used += bytes.length; pool.set(fact.sha256, { bytes, fact, refs: 1 }); }
      const ticket = randomUUID();
      tickets.set(ticket, { expires: now() + limits.ttl, sha256: fact.sha256, originalName: args.originalName as string | undefined });
      timer ??= setInterval(expire, Math.min(60_000, limits.ttl)).unref();
      return { ticket, ...fact, ...(orientation !== undefined ? { orientation } : {}) };
    } finally { active--; }
  }
  function claim(input: { ticket: string; sha256: string; byteLength: number; mimeType?: string }) {
    expire();
    const entry = tickets.get(input.ticket);
    if (!entry) throw hostError('recipe_source_unavailable', 'Input ticket is missing or expired. Stage the file again.');
    const { bytes, fact } = pool.get(entry.sha256)!;
    if (input.sha256 !== fact.sha256 || input.byteLength !== fact.byteLength || (input.mimeType !== undefined && input.mimeType !== fact.mimeType)) throw changed();
    return { fact, bytes, originalName: entry.originalName };
  }
  return { stage, claim };
}
export const { stage: stageRecipeInput, claim: claimInput } = createInputStaging();

export function snapshotFacts(snapshot: InputSnapshot): InputImageFact[] {
  return [...(snapshot.source ? [snapshot.source] : []), ...(snapshot.mask ? [snapshot.mask] : []), ...snapshot.references];
}
export interface HistoryInputTarget { id: string; revision: number; slot: 'source' | 'mask' | 'reference'; index?: number }
export function historyInputSlot(repo: LibraryRepository, target: HistoryInputTarget): InputImageSlot {
  const { id, revision, slot, index = slot === 'reference' ? 0 : undefined } = target;
  if (!Number.isSafeInteger(revision) || revision < 1 || !['source','mask','reference'].includes(slot) || (slot === 'reference' ? !Number.isSafeInteger(index) || index! < 0 : index !== undefined)) throw invalid('Specify an exact history input slot; only reference takes a required index.');
  const item = repo.get('history', id, revision);
  if (!item || !repo.get('history', id)) throw hostError('library_not_found', 'The requested history revision is not available.');
  const snapshot: InputSnapshot | undefined = item.payload.inputSnapshot;
  const fact = slot === 'reference' ? snapshot?.references[index!] : snapshot?.[slot];
  if (!fact) throw hostError('image_unavailable', 'The requested image was not recorded for this history revision.');
  return fact;
}
export function inputRoot(repo?: LibraryRepository) {
  const library = repo?.libraryDirectory ?? activeLibraryPaths()?.libraryDirectory;
  return library ? path.join(library, 'input-blobs') : resolveDataPaths().inputBlobs;
}
export function inputBlobPath(fact: BlobIdentity, root = inputRoot()) {
  if (!digestPattern.test(fact.sha256) || !Object.hasOwn(inputExtensions, fact.mimeType)) throw invalid('Invalid input image identity.');
  return path.join(root, 'sha256', fact.sha256.slice(0, 2), `${fact.sha256}.${inputExtensions[fact.mimeType]}`);
}
const pins = new Map<string, number>();
export function pinInput(sha256: string) {
  pins.set(sha256, (pins.get(sha256) ?? 0) + 1);
  return () => { const count = pins.get(sha256)!; if (count === 1) pins.delete(sha256); else pins.set(sha256, count - 1); };
}
function checkDirectory(directory: string, create: boolean) {
  if (create) {
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  }
  if (!fs.lstatSync(directory).isDirectory()) throw hostError('image_unavailable', 'Input storage is not a plain directory.');
}
function checkShard(root: string, file: string, create: boolean) {
  if (create) fs.mkdirSync(path.dirname(root), { recursive: true, mode: 0o700 });
  for (const directory of [path.dirname(root), root, path.join(root, 'sha256'), path.dirname(file)]) checkDirectory(directory, create && directory !== path.dirname(root));
}
function verify(fact: Binding, bytes: Buffer) {
  if (bytes.length !== fact.byteLength || inputMime(bytes) !== fact.mimeType || inputHash(bytes) !== fact.sha256) throw changed();
}
/** Only a digest derived from a verified record authorizes a read. Never accept a path from a request. */
export function readInput(fact: Binding, root = inputRoot()): Buffer {
  const file = inputBlobPath(fact, root);
  try {
    checkShard(root, file, false);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size !== fact.byteLength || stat.size > 128 * 1024 * 1024) throw changed();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) throw changed();
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!read) throw changed();
        offset += read;
      }
      if (fs.fstatSync(fd).size !== bytes.length) throw changed();
      verify(fact, bytes);
      return bytes;
    } finally { fs.closeSync(fd); }
  } catch (error: any) {
    if (['image_changed', 'image_unavailable'].includes(error?.code)) throw error;
    throw hostError('image_unavailable', 'The saved input image is missing or unreadable.');
  }
}
/** No asynchronous gaps within publication or a read. link never overwrites even a racing, corrupt occupant. */
export function writeInput(fact: Binding, bytes: Buffer, root = inputRoot()): void {
  const file = inputBlobPath(fact, root);
  verify(fact, bytes);
  checkShard(root, file, true);
  if (fs.existsSync(file)) { readInput(fact, root); return; }
  const pending = `${file}.${randomUUID()}.pending`;
  const fd = fs.openSync(pending, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.linkSync(pending, file); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; readInput(fact, root); }
  } finally { fs.unlinkSync(pending); }
}

/** Enumerate every root before deleting anything. Call with the recipe-store sequence held; live roots and
 * pins are sampled synchronously at sweep time so a batch → history transfer cannot fall between scans. */
export async function collectInputBlobs(roots: () => Promise<Iterable<string>>, live: () => Iterable<string>, root = inputRoot(), now = Date.now()) {
  const tree = path.join(root, 'sha256');
  let removed = 0;
  try {
    if (!fs.existsSync(tree)) return { skipped: false, removed };
    for (const dir of [path.dirname(root), root, tree]) checkDirectory(dir, false);
    const marked = new Set(await roots());
    for (const hash of live()) marked.add(hash);
    for (const hash of marked) if (!digestPattern.test(hash)) throw invalid('Invalid GC root.');
    const cutoff = now - 24 * 60 * 60 * 1000;
    for (const shard of fs.readdirSync(tree, { withFileTypes: true })) {
      if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue;
      const dir = path.join(tree, shard.name);
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const match = /^([a-f0-9]{64})\.(?:png|jpg|webp|gif)(?:\.[a-f0-9-]{36}\.pending)?$/.exec(entry.name);
        if (!match || !entry.isFile() || !match[1].startsWith(shard.name) || marked.has(match[1]) || pins.has(match[1])) continue;
        const file = path.join(dir, entry.name), info = fs.lstatSync(file);
        if (info.isFile() && info.mtimeMs < cutoff) { fs.unlinkSync(file); removed++; }
      }
    }
    return { skipped: false, removed };
  } catch { return { skipped: true, removed }; }
}

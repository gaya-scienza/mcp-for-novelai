import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import type { LibraryRepository } from './library/repository';
import { LIBRARY_KINDS, knownCollectionNamespace, type LibrarySnapshot, type PendingFileOperation } from './library/types';
import { validateLibraryPayload } from './library/validation';
import { assignStudyGroups, convertStudyPayload, derivedUuid, renameStudyLinks } from './library/migrate-v8';
import { pinInput, readInput, snapshotFacts, writeInput } from './input-media-store';
import type { InputImageFact, InputSnapshot } from '../src/types';
import type { ReadableBackupZip } from './data-backup-zip';
import { readMaterialCoverMetadata } from './material-covers';
import { hostError, type HostErrorParams } from './host-error';
import { errorText, hostMessage, type HostDetail } from './host-message';

const MANIFEST = 'library/manifest.json';
const MAX_MANIFEST = 128 * 1024 * 1024;
const MAX_ASSET = 256 * 1024 * 1024;
const MAX_TOTAL = 2 * 1024 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
/** Refuses the archive: code library_archive_invalid with the case as its reason (library_archive.<reason>). */
const fail: (reason: string, message: string, params?: HostErrorParams) => never = (reason, message, params) => { throw hostError('library_archive_invalid', message, `library_archive.${reason}`, params); };
/** The archive manifest as JSON; text that is not JSON is an invalid manifest (not a parser message). */
const manifestJson = (bytes: Buffer): unknown => { try { return JSON.parse(bytes.toString('utf8')); } catch { return fail('manifest_invalid', 'The material archive manifest is invalid.'); } };
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const identity = (kind: string, id: string) => JSON.stringify([kind, id]);
const absoluteSource = (file: string) => path.posix.isAbsolute(file) || path.win32.isAbsolute(file);
const sourceKey = (file: string) => /^[a-z]:[\\/]|^\\\\/i.test(file) ? path.win32.normalize(file) : path.posix.normalize(file);
const extension = (file: string) => /\.(png|jpe?g|webp|gif|avif|bmp)$/i.exec(file)?.[0].toLowerCase() ?? '.bin';
const mediaUrl = (file: string) => `nai-local://file/${encodeURIComponent(pathToFileURL(file).toString())}`;
/** 'study': a file of the controlled legacy folder <library>/studies/<uuid>/ (a study of an older archive, or a reference
 * image the v9 migration kept in place there); it is restored to the same place under the target library folder. */
type Destination = { area: 'media'; extension: string } | { area: 'cover'; name: string } | { area: 'study'; id: string; name: string };
interface ArchiveFile { sourcePath: string; destination: Destination; sha256: string | null; byteLength: number; reason?: string }
/**
 * A recipe input (input-blobs CAS) a history record's inputSnapshot names. stored: its bytes are library/blobs/<sha256>
 * (shared with the image files: the same bytes are kept once); otherwise reason says why they are not.
 */
interface ArchiveInput { sha256: string; mimeType: InputImageFact['mimeType']; byteLength: number; stored: boolean; reason?: string }
/** inputs is absent in archives of versions before the recipe inputs (read as none). */
interface ArchiveManifest { format: 'novelai-library-archive'; schemaVersion: 1; snapshot: LibrarySnapshot; files: ArchiveFile[]; inputs?: ArchiveInput[] }
export interface LibraryArchiveOptions {
  repository: LibraryRepository;
  libraryDirectory: string;
  userDataRoot: string;
  /** Current configured output roots, when generated images live outside userData. */
  assetRoots?: string[];
  includeAssets?: boolean;
  /** Test-only: a smaller per-archive image byte budget than the 2 GiB default (backup side only). */
  maxTotalBytes?: number;
  toFileUrl?: (file: string) => string;
}
export interface LibraryArchiveSummary { items: number; versions: number; assets: number; missing: number; warnings: string[] }
export interface LibraryArchiveInspection { present: boolean; missing: number; warnings: string[] }
/** warnings are English; warningDetails are the same warnings as host texts the window renders in its language. */
export interface LibraryRestoreSummary { present: boolean; imported: number; conflicts: number; assets: number; missing: number; warnings: string[]; warningDetails: HostDetail[] }

function portableSnapshot(repo: LibraryRepository): LibrarySnapshot {
  const snapshot = structuredClone(repo.exportSnapshot());
  // These are local execution state, not authored library data or instructions to replay.
  snapshot.fileOperations = [];
  snapshot.collections = snapshot.collections.filter(value => knownCollectionNamespace(value.namespace));
  snapshot.memberships = snapshot.memberships.filter(value => knownCollectionNamespace(value.namespace));
  return snapshot;
}

const STUDY_FILE = /^(original\.(png|jpg|webp)|preview\.webp)$/;
const STUDY_SUFFIX: Record<string,string> = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
/** The legacy-folder destination of a file directly in <library>/studies/<uuid>/ (original.* or preview.webp), else null. */
function studyDestination(file: string, libraryDirectory: string): Destination | null {
  const relative = path.relative(path.join(path.resolve(libraryDirectory),'studies'),path.resolve(file)).split(path.sep);
  return relative.length === 2 && UUID.test(relative[0]) && STUDY_FILE.test(relative[1]) ? {area:'study',id:relative[0],name:relative[1]} : null;
}

function referencedFiles(snapshot: LibrarySnapshot, libraryDirectory: string) {
  const files = new Map<string, { sourcePath: string; destination: Destination; expectedHash?: string }>();
  const add = (file: unknown, destination: Destination, expectedHash?: unknown) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return;
    const sourcePath = path.resolve(file);
    files.set(`${sourcePath}\0${JSON.stringify(destination)}`, {sourcePath, destination, ...(typeof expectedHash === 'string' && HASH.test(expectedHash) ? {expectedHash} : {})});
  };
  const image = (value: unknown) => {
    if (!object(value)) return;
    const file = value.filePath ?? value.path;
    if (typeof file !== 'string' || !path.isAbsolute(file)) return;
    add(file, studyDestination(file,libraryDirectory) ?? {area:'media',extension:extension(file)}, value.sha256);
  };
  for (const item of snapshot.items) {
    const payload = item.payload;
    image(payload); image(payload.image);
    for (const value of [...(Array.isArray(payload.previewImages) ? payload.previewImages : []), ...(Array.isArray(payload.images) ? payload.images : [])]) image(value);
  }
  for (const asset of snapshot.assets) image(asset.payload);
  for (const {cover} of snapshot.covers) if (cover && HASH.test(cover.sha256)) add(path.join(libraryDirectory,'covers',`${cover.sha256}.webp`),{area:'cover',name:`${cover.sha256}.webp`},cover.sha256);
  return [...files.values()];
}

/** The recipe input store of this library (dataPaths.inputBlobs: <library>/input-blobs, input-media-store.ts). */
const inputStore = (options: { libraryDirectory: string }) => path.join(options.libraryDirectory,'input-blobs');
/** The input snapshots a library record carries: a history record's own, and the one of an artist favorite's image. */
function inputSnapshots(payload: Record<string, any>): InputSnapshot[] {
  return [payload?.inputSnapshot,payload?.image?.inputSnapshot].filter((value): value is InputSnapshot => object(value));
}
/** The distinct recipe inputs (by SHA-256) the input snapshots of these records name, in record order. */
function referencedInputs(items: LibrarySnapshot['items']) {
  const facts = new Map<string, InputImageFact>();
  for (const item of items) if (item.kind === 'history' || item.kind === 'artist_favorite') for (const snapshot of inputSnapshots(item.payload)) {
    for (const fact of snapshotFacts(snapshot)) if (!facts.has(fact.sha256)) facts.set(fact.sha256, fact);
  }
  return facts;
}
/** Why bytes were left out, without paths: file-system errors carry the full path, and path-free reasons group into one warning. */
class SkipReason extends Error {}
function skipReason(error: unknown, subject: 'linked image' | 'recipe input image') {
  const code = (error as {code?: unknown})?.code;
  if (code === 'ENOENT') return `The ${subject} does not exist.`;
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) return `The ${subject} cannot be read (${code}).`;
  return error instanceof SkipReason || (subject === 'linked image' && error instanceof Error) ? (error as Error).message : `The ${subject} cannot be read.`;
}

async function boundedRead(file: string, roots: string[]) {
  const resolved = await fs.realpath(file);
  if (!roots.some(root => resolved.startsWith(`${root}${path.sep}`))) fail('image_outside_roots', 'A linked image is outside the current controlled material or output directories.');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_ASSET) fail('image_size_invalid', 'A linked image is empty or larger than 256 MiB.');
    const bytes = Buffer.alloc(stat.size + 1); let position = 0;
    while (position < bytes.length) { const result = await handle.read(bytes,position,bytes.length-position,null); if (!result.bytesRead) break; position += result.bytesRead; }
    if (position !== stat.size) fail('image_changed', 'A linked image changed during the backup.');
    return bytes.subarray(0,position);
  } finally { await handle.close(); }
}

/** Bytes of the distinct image files and recipe inputs the library references (stat only; unreadable files count 0). */
export async function libraryAssetBytes(options: { repository: LibraryRepository; libraryDirectory: string }): Promise<number> {
  const snapshot = portableSnapshot(options.repository), seen = new Set<string>(); let total = 0;
  for (const file of referencedFiles(snapshot, options.libraryDirectory)) {
    if (seen.has(file.sourcePath)) continue; seen.add(file.sourcePath);
    try { const stat = await fs.stat(file.sourcePath); if (stat.isFile()) total += stat.size; } catch { /* missing files add nothing */ }
  }
  for (const fact of referencedInputs(snapshot.items).values()) total += fact.byteLength;
  return total;
}

/**
 * Adds only the library snapshot, the explicitly referenced image bytes and the recipe inputs the history records'
 * input snapshots name to an existing backup ZIP.
 */
export async function appendLibraryArchive(zip: JSZip, options: LibraryArchiveOptions): Promise<LibraryArchiveSummary> {
  const snapshot = portableSnapshot(options.repository), facts = referencedInputs(snapshot.items);
  // A concurrent deletion must not invalidate the snapshot while the archive awaits other files.
  const releases = [...facts.keys()].map(pinInput);
  try { return await appendSnapshot(zip, options, snapshot, facts); }
  finally { for (const release of releases) release(); }
}
async function appendSnapshot(zip: JSZip, options: LibraryArchiveOptions, snapshot: LibrarySnapshot, facts: Map<string, InputImageFact>): Promise<LibraryArchiveSummary> {
  const files: ArchiveFile[] = [], inputs: ArchiveInput[] = [], warnings: string[] = [];
  const roots: string[] = [];
  for (const directory of [options.libraryDirectory,options.userDataRoot,...(options.assetRoots ?? [])]) {
    try { if (!(await fs.lstat(directory)).isSymbolicLink()) roots.push(await fs.realpath(directory)); } catch { /* Missing roots produce explicit per-file warnings below. */ }
  }
  const hashes = new Set<string>(), budget = Math.min(MAX_TOTAL, options.maxTotalBytes ?? MAX_TOTAL); let total = 0;
  const store = (sha256: string, bytes: Buffer, limitMessage: string) => {
    if (hashes.has(sha256)) return;
    if (total + bytes.length > budget) throw new SkipReason(limitMessage);
    total += bytes.length; hashes.add(sha256); zip.file(`library/blobs/${sha256}`,bytes,{binary:true,compression:'STORE'});
  };
  // When the byte budget cannot hold every image, spend it first on tag covers and the legacy study folder
  // (imported reference originals), then the other linked images, then recipe inputs. Order within each tier is unchanged.
  const tier = (file: {sourcePath:string; destination:Destination}) => file.destination.area === 'cover' || file.destination.area === 'study' ? 0 : 1;
  const ordered = referencedFiles(snapshot,options.libraryDirectory).map((file,index)=>({file,index})).sort((a,b)=>tier(a.file)-tier(b.file)||a.index-b.index).map(value=>value.file);
  const skipped = new Map<string,string[]>();
  const skip = (reason: string, name: string) => { const names = skipped.get(reason) ?? []; names.push(name); skipped.set(reason,names); };
  for (const file of ordered) {
    try {
      if (options.includeAssets === false) throw new SkipReason('This backup does not include image bytes.');
      const bytes = await boundedRead(file.sourcePath,roots), sha256 = digest(bytes);
      if (file.expectedHash && file.expectedHash !== sha256) throw new SkipReason('A linked image does not match its saved SHA-256.');
      store(sha256, bytes, 'Linked images exceed the 2 GiB limit of this archive.');
      files.push({sourcePath:file.sourcePath,destination:file.destination,sha256,byteLength:bytes.length});
    } catch (error) {
      const reason = skipReason(error,'linked image');
      files.push({sourcePath:file.sourcePath,destination:file.destination,sha256:null,byteLength:0,reason});
      skip(reason,path.basename(file.sourcePath));
    }
  }
  for (const fact of facts.values()) {
    const entry = {sha256:fact.sha256,mimeType:fact.mimeType,byteLength:fact.byteLength};
    try {
      if (options.includeAssets === false) throw new SkipReason('This backup does not include image bytes.');
      const bytes = readInput(fact,inputStore(options));
      store(fact.sha256, bytes, 'Recipe input images exceed the 2 GiB limit of this archive.');
      inputs.push({...entry,stored:true});
    } catch (error) {
      const reason = skipReason(error,'recipe input image');
      inputs.push({...entry,stored:false,reason});
      skip(reason,`input ${fact.sha256.slice(0,12)}`);
    }
  }
  // One warning per reason: a lightweight backup of a large library would otherwise emit one
  // line per image and exceed the backup manifest's 10000-warning limit on read-back.
  for (const [reason,names] of skipped) warnings.push(names.length === 1 ? `${names[0]}: ${reason}` : `${names.length} linked images: ${reason} (for example ${names.slice(0,3).join(', ')})`);
  const manifest: ArchiveManifest = {format:'novelai-library-archive',schemaVersion:1,snapshot,files,inputs};
  const data = JSON.stringify(manifest);
  if (Buffer.byteLength(data) > MAX_MANIFEST) fail('manifest_too_large', 'The material versions and relations exceed 128 MiB; no incomplete snapshot was made.');
  zip.file(MANIFEST,data);
  return {items:new Set(snapshot.items.map(item=>identity(item.kind,item.id))).size,versions:snapshot.items.length,assets:hashes.size,missing:files.filter(file=>!file.sha256).length+inputs.filter(input=>!input.stored).length,warnings};
}

async function zipBytes(zip: JSZip|ReadableBackupZip, name: string, maximum: number): Promise<Buffer> {
  const entry = zip.file(name);
  if (!entry || entry.dir) fail('entry_missing', `The archive is missing ${name}.`, { name });
  if(!('nodeStream' in entry)){
    const bytes=await entry.async('nodebuffer');
    if(bytes.length>maximum)fail('entry_too_large', 'An archive entry exceeds the limit once uncompressed.');
    return bytes;
  }
  return new Promise((resolve,reject)=> {
    let length = 0, done = false; const chunks: Buffer[] = [];
    const stream = entry.nodeStream('nodebuffer') as Readable;
    stream.on('data',(data: Buffer)=>{ if (done) return; length += data.length; if (length > maximum) { stream.destroy(hostError('library_archive_invalid', 'An archive entry exceeds the limit once uncompressed.', 'library_archive.entry_too_large')); return; } chunks.push(data); });
    stream.on('error',(error: Error)=>{ if (!done) { done = true; reject(error); } });
    stream.on('end',()=>{ if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    stream.resume();
  });
}

const INPUT_MIME: readonly string[] = ['image/png','image/jpeg','image/webp','image/gif'];
const pathStyle = (file: string) => /^[a-z]:[\\/]|^\\\\/i.test(file) ? path.win32 : path.posix;
/**
 * Archives of versions before library v9 carry imported images as 'study' items, with relations, memberships, asset
 * links, covers and material links naming them. They are read as the reference presets the v9 migration makes of them
 * (library/migrate-v8.ts: same id, revisions, times, group from the names): the original stays the study folder's
 * listed file, so the archive then reads like one of a migrated library and restores the original and preview to
 * <library>/studies/<uuid>/ of the target.
 */
function convertLegacyStudies(value: Record<string, any>) {
  const snapshot = value.snapshot as Record<string, any[]>, files = value.files as any[];
  const studies = snapshot.items.filter(item => object(item) && item.kind === 'study');
  if (!studies.length) return;
  const taken = new Set<string>(snapshot.items.filter(item => object(item) && item.kind === 'reference_preset').map(item => item.id));
  const ids = new Map<string,string>(), names = new Map<string,{revision:number;name:unknown;originalName:unknown;group:unknown}>();
  for (const item of studies) {
    if (typeof item.id !== 'string' || !UUID.test(item.id)) fail('study_identity_invalid', 'A study identity cannot be turned into a controlled original path.');
    const latest = names.get(item.id);
    if (!latest || Number(item.revision) > latest.revision) names.set(item.id,{revision:Number(item.revision),name:item.name,originalName:item.payload?.originalName,group:item.payload?.study?.group ?? item.payload?.group});
  }
  const conflicts = [...names.keys()].filter(id => taken.has(id)).sort();
  for (const id of names.keys()) { taken.add(id); ids.set(id, id); }
  for (const id of conflicts) {
    let attempt = 0, next = derivedUuid(`${id}:${attempt}`);
    while (taken.has(next)) next = derivedUuid(`${id}:${++attempt}`);
    taken.add(next); ids.set(id, next);
  }
  const groups = assignStudyGroups([...names].map(([id, facts]) => ({ id, ...facts })));
  const listed = (id: string, name: string, hash: unknown) => files.find(file => object(file) && object(file.destination) && file.destination.area === 'study' && file.destination.id === id && file.destination.name === name && (file.sha256 === null || file.sha256 === hash) && typeof file.sourcePath === 'string' && absoluteSource(file.sourcePath));
  for (const item of studies) {
    const legacy = object(item.payload) && object(item.payload.study) ? item.payload : null;
    const suffix = legacy ? STUDY_SUFFIX[legacy.study.mimeType] : undefined;
    if (!legacy || !suffix) return fail('study_format_invalid', 'A study original has an invalid format.');
    const original = listed(item.id,`original.${suffix}`,legacy.study.sha256), preview = listed(item.id,'preview.webp',legacy.previewSha256);
    if (!original || (legacy.previewSha256 && !preview)) fail('study_unlisted', 'A study original or preview has no matching file entry.');
    const style = pathStyle(original.sourcePath), sourceLibrary = style.dirname(style.dirname(style.dirname(original.sourcePath)));
    const id = ids.get(item.id)!;
    let payload: Record<string, any>;
    try { payload = convertStudyPayload(legacy, item.id, sourceLibrary, { group: groups.get(item.id), presetId: id }); }
    catch { return fail('item_invalid', 'The material archive has an unsupported or damaged item.'); }
    // The original and preview are exactly the listed files, whatever path style the archiving system used.
    payload.filePath = original.sourcePath;
    if (preview && Array.isArray(payload.previewImages)) for (const image of payload.previewImages) if (object(image) && typeof image.filePath === 'string' && /[\\/]preview\.webp$/.test(image.filePath)) image.filePath = preview.sourcePath;
    Object.assign(item,{kind:'reference_preset',id,payload,source:{namespace:'reference_preset',legacyId:item.id}});
  }
  const mapped = (id: unknown) => typeof id === 'string' ? ids.get(id) ?? id : id;
  for (const item of snapshot.items) if (object(item) && ['tag','combo','note'].includes(item.kind)) item.payload = renameStudyLinks(item.payload, ids) ?? item.payload;
  for (const relation of snapshot.relations) if (object(relation)) {
    if (relation.kind === 'study') Object.assign(relation,{kind:'reference_preset',id:mapped(relation.id)});
    if (relation.targetKind === 'study') Object.assign(relation,{targetKind:'reference_preset',targetId:mapped(relation.targetId)});
    if (object(relation.payload) && 'studyId' in relation.payload) relation.payload = Object.fromEntries(Object.entries(relation.payload).map(([key,entry]) => key === 'studyId' ? ['referencePresetId',mapped(entry)] : [key,entry]));
  }
  for (const membership of snapshot.memberships) if (object(membership) && membership.kind === 'study') Object.assign(membership,{kind:'reference_preset',id:mapped(membership.id)});
  for (const cover of snapshot.covers) if (object(cover) && cover.kind === 'study') Object.assign(cover,{kind:'reference_preset',id:mapped(cover.id)});
  // A study's original/preview asset links are projected again from the converted record when it is written.
  snapshot.assetLinks = snapshot.assetLinks.filter(link => !(object(link) && link.kind === 'study'));
}

function checkedManifest(value: unknown): ArchiveManifest {
  if (!object(value) || value.format !== 'novelai-library-archive' || value.schemaVersion !== 1 || !object(value.snapshot) || !Array.isArray(value.files) || value.files.length > 100000) fail('manifest_invalid', 'The material archive manifest is invalid.');
  const snapshot = value.snapshot as LibrarySnapshot;
  for (const field of ['items','collections','memberships','relations','assets','assetLinks','covers'] as const) if (!Array.isArray(snapshot[field])) fail('snapshot_incomplete', 'The material archive is missing its version or relation lists.');
  if (snapshot.schemaVersion !== 1 || snapshot.items.length > 100000) fail('version_invalid', 'The material archive version is invalid.');
  convertLegacyStudies(value);
  const versions = new Set<string>();
  for (const item of snapshot.items) {
    if (!object(item) || !LIBRARY_KINDS.includes(item.kind) || typeof item.id !== 'string' || !item.id || !Number.isSafeInteger(item.revision) || item.revision < 1 || item.schemaVersion !== 1 || typeof item.name !== 'string' || typeof item.archived !== 'boolean' || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string' || !object(item.source) || typeof item.source.namespace !== 'string') fail('item_invalid', 'The material archive has an unsupported or damaged item.');
    validateLibraryPayload(item.kind,item.payload);
    const key = JSON.stringify([item.kind,item.id,item.revision]); if (versions.has(key)) fail('duplicate_version', 'The material archive has a duplicate version.'); versions.add(key);
  }
  const keys = new Set<string>();
  for (const file of value.files as ArchiveFile[]) {
    if (!object(file) || typeof file.sourcePath !== 'string' || !absoluteSource(file.sourcePath) || !object(file.destination) || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0 || file.byteLength > MAX_ASSET || (file.sha256 !== null && (typeof file.sha256 !== 'string' || !HASH.test(file.sha256)))) fail('files_invalid', 'The material archive file list is invalid.');
    const target = file.destination;
    if (target.area === 'media' ? !/^\.(png|jpe?g|webp|gif|avif|bmp|bin)$/.test(target.extension) : target.area === 'cover' ? !/^[a-f0-9]{64}\.webp$/.test(target.name) || (file.sha256 !== null && target.name !== `${file.sha256}.webp`) : target.area === 'study' ? !UUID.test(target.id) || !STUDY_FILE.test(target.name) : true) fail('target_invalid', 'A target path of the material archive is invalid.');
    const key = `${file.sourcePath}\0${JSON.stringify(target)}`; if (keys.has(key)) fail('files_duplicate', 'The material archive file list has duplicates.'); keys.add(key);
  }
  // Recipe inputs: every input a history record's snapshot names is listed once, with the same format and size.
  const inputs = value.inputs === undefined ? [] : value.inputs;
  if (!Array.isArray(inputs) || inputs.length > 100000) fail('files_invalid', 'The material archive file list is invalid.');
  const listedInputs = new Map<string,ArchiveInput>();
  for (const input of inputs as ArchiveInput[]) {
    if (!object(input) || typeof input.sha256 !== 'string' || !HASH.test(input.sha256) || listedInputs.has(input.sha256) || !INPUT_MIME.includes(input.mimeType) || !Number.isSafeInteger(input.byteLength) || input.byteLength < 1 || input.byteLength > MAX_ASSET || typeof input.stored !== 'boolean' || (input.reason !== undefined && typeof input.reason !== 'string')) fail('files_invalid', 'The material archive file list is invalid.');
    listedInputs.set(input.sha256,input);
  }
  for (const item of snapshot.items) if (item.kind === 'history' || item.kind === 'artist_favorite') for (const inputSnapshot of inputSnapshots(item.payload)) for (const fact of snapshotFacts(inputSnapshot)) {
    const listed = listedInputs.get(fact.sha256);
    if (!listed || listed.mimeType !== fact.mimeType || listed.byteLength !== fact.byteLength) fail('reference_unlisted', 'A material reference has no controlled file entry.');
  }
  value.inputs = inputs;
  // Fields and collection namespaces this version does not know are ignored (left out of the import).
  snapshot.fileOperations = [];
  snapshot.collections = snapshot.collections.filter(item=>knownCollectionNamespace(item?.namespace));
  snapshot.memberships = snapshot.memberships.filter(item=>knownCollectionNamespace(item?.namespace));
  const sources = new Set((value.files as ArchiveFile[]).map(file=>sourceKey(file.sourcePath)));
  const checkPaths = (payload: Record<string,any>) => {
    for (const image of [payload,payload.image,...(Array.isArray(payload.previewImages)?payload.previewImages:[]),...(Array.isArray(payload.images)?payload.images:[])]) if (object(image)) {
      for (const key of ['filePath','path']) if (typeof image[key] === 'string' && image[key] && (!absoluteSource(image[key]) || !sources.has(sourceKey(image[key])))) fail('reference_unlisted', 'A material reference has no controlled file entry.');
    }
  };
  for (const item of snapshot.items) checkPaths(item.payload);
  for (const asset of snapshot.assets) { if (!object(asset) || !object(asset.payload)) fail('assets_invalid', 'The material asset list is invalid.'); checkPaths(asset.payload); }
  // Covers are checked as the library reads them, so a cover this version would refuse to show is refused here, before anything is imported.
  for (const entry of snapshot.covers) {
    if (!object(entry) || typeof entry.id !== 'string' || !LIBRARY_KINDS.includes(entry.kind)) fail('covers_invalid', 'The cover list of the material archive is invalid.');
    if (entry.cover === null) continue;
    if (object(entry.cover) && entry.cover.source !== 'local' && !Object.hasOwn(entry.cover, 'rating')) fail('cover_rating_missing', `The Danbooru cover of tag ${entry.id} in the material archive has no rating; this version does not support such cover records.`, { id: entry.id });
    try { readMaterialCoverMetadata(entry.cover); } catch (error: any) { fail('cover_unsupported', `This version does not support the cover record of tag ${entry.id} in the material archive: ${errorText(error, 'invalid format')}`, { id: entry.id, detail: errorText(error, 'invalid format') }); }
  }
  for (const {cover} of snapshot.covers) if (cover && HASH.test(cover.sha256) && !value.files.some((file:ArchiveFile)=>file.destination.area === 'cover' && file.destination.name === `${cover.sha256}.webp`)) fail('cover_unlisted', 'A cover has no matching file entry.');
  return value as unknown as ArchiveManifest;
}

/** Every stored blob (image files and recipe inputs), each read once and checked against its declared size and SHA-256. */
async function readBlobs(zip: JSZip|ReadableBackupZip, entries: Array<{sha256: string; byteLength: number}>, keep: boolean) {
  const sizes = new Map<string,number>(), bytesOf = new Map<string,Buffer>(); let total = 0;
  for (const entry of entries) {
    const previous = sizes.get(entry.sha256);
    if (previous !== undefined) { if (previous !== entry.byteLength) fail('blob_size_conflict', 'The same image checksum has different sizes.'); continue; }
    const bytes = await zipBytes(zip,`library/blobs/${entry.sha256}`,Math.min(MAX_ASSET,MAX_TOTAL-total));
    if (bytes.length !== entry.byteLength || digest(bytes) !== entry.sha256) fail('blob_checksum_failed', 'The size or SHA-256 check of a material archive image failed.');
    total += bytes.length; sizes.set(entry.sha256,bytes.length); if (keep) bytesOf.set(entry.sha256,bytes);
  }
  return bytesOf;
}
const storedEntries = (manifest: ArchiveManifest) => [
  ...manifest.files.flatMap(file => file.sha256 ? [{sha256:file.sha256,byteLength:file.byteLength}] : []),
  ...(manifest.inputs ?? []).filter(input => input.stored),
];
const unavailable = (manifest: ArchiveManifest) => [
  ...manifest.files.filter(file => !file.sha256).map(file => file.reason ?? 'The linked image cannot be read.'),
  ...(manifest.inputs ?? []).filter(input => !input.stored).map(input => input.reason ?? 'The recipe input image cannot be read.'),
];

/** Validates the embedded library manifest and every declared blob without
 * publishing files or SQL. This is used by backup inspection so a forged
 * top-level complete flag cannot hide missing or corrupt library content. */
export async function inspectLibraryArchive(zip: JSZip|ReadableBackupZip): Promise<LibraryArchiveInspection> {
  if (!zip.file(MANIFEST)) return {present:false,missing:0,warnings:[]};
  const manifest = checkedManifest(manifestJson(await zipBytes(zip,MANIFEST,MAX_MANIFEST)));
  await readBlobs(zip,storedEntries(manifest),false);
  const warnings = unavailable(manifest);
  return {present:true,missing:warnings.length,warnings};
}

function targetFile(file: ArchiveFile, options: LibraryArchiveOptions) {
  const target = file.destination;
  if (target.area === 'study') return path.join(options.libraryDirectory,'studies',target.id,target.name);
  if (target.area === 'cover') return path.join(options.libraryDirectory,'covers',target.name);
  return path.join(options.userDataRoot,'library-media',`${file.sha256 ?? `missing-${digest(file.sourcePath)}`}${target.extension}`);
}
function relocatePayload(payload: Record<string, any>, locations: Map<string,string>, toFileUrl: (file:string)=>string) {
  const image = (value: unknown) => {
    if (!object(value)) return;
    for (const key of ['filePath','path']) if (typeof value[key] === 'string' && locations.has(sourceKey(value[key]))) {
      value[key] = locations.get(sourceKey(value[key]))!;
      if (key === 'filePath' || typeof value.fileUrl === 'string') value.fileUrl = toFileUrl(value[key]);
    }
  };
  image(payload); image(payload.image);
  for (const entry of [...(Array.isArray(payload.previewImages)?payload.previewImages:[]),...(Array.isArray(payload.images)?payload.images:[])]) image(entry);
}

async function ensureDirectory(directory: string, root: string) {
  const absoluteRoot = path.resolve(root), absolute = path.resolve(directory);
  if (absolute !== absoluteRoot && !absolute.startsWith(`${absoluteRoot}${path.sep}`)) fail('restore_outside_root', 'A restore directory is outside the current material root.');
  await fs.mkdir(absoluteRoot,{recursive:true,mode:0o700});
  if ((await fs.lstat(absoluteRoot)).isSymbolicLink()) fail('restore_root_symlink', 'The restore root cannot be a symbolic link.');
  let current = absoluteRoot;
  for (const segment of path.relative(absoluteRoot,absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current,segment);
    await fs.mkdir(current,{mode:0o700}).catch(error=>{if(error.code !== 'EEXIST') throw error;});
    const stat = await fs.lstat(current); if (!stat.isDirectory() || stat.isSymbolicLink()) fail('restore_path_unsafe', 'A restore directory has an unsafe path.');
  }
}

/** Merges absent identities only. Existing items and their complete revision histories remain untouched. */
export async function restoreLibraryArchive(zip: JSZip|ReadableBackupZip, options: LibraryArchiveOptions): Promise<LibraryRestoreSummary> {
  if (!zip.file(MANIFEST)) return {present:false,imported:0,conflicts:0,assets:0,missing:0,warnings:[],warningDetails:[]};
  const manifest = checkedManifest(manifestJson(await zipBytes(zip,MANIFEST,MAX_MANIFEST)));
  const snapshot = manifest.snapshot, existing = options.repository.exportSnapshot(), warningDetails: HostDetail[] = [];
  const warn = (detail: HostDetail) => { warningDetails.push(detail); };
  const conflicts = new Set<string>(), accepted = new Set<string>(), existingItems = new Set(existing.items.map(item=>identity(item.kind,item.id)));
  // An identity in Recently Deleted counts as existing: its newer state is restored from there, never shadowed by an older backup copy.
  const deleted = new Set<string>(); for (const kind of LIBRARY_KINDS) for (const id of options.repository.trashedIds(kind)) deleted.add(identity(kind,id));
  let inTrash = 0;
  for (const item of snapshot.items) { const key = identity(item.kind,item.id); if (existingItems.has(key)) conflicts.add(key); else if (deleted.has(key)) { if (!conflicts.has(key)) inTrash++; conflicts.add(key); } else accepted.add(key); }
  const existingAssets = new Map(existing.assets.map(asset=>[asset.id,asset]));
  for (const link of snapshot.assetLinks) if (accepted.has(identity(link.kind,link.id)) && existingAssets.has(link.assetId)) {
    const incoming = snapshot.assets.find(asset=>asset.id === link.assetId);
    if (JSON.stringify(incoming) !== JSON.stringify(existingAssets.get(link.assetId))) { const key = identity(link.kind,link.id); accepted.delete(key); conflicts.add(key); }
  }
  if (conflicts.size) warn(hostMessage('backup_warning', `${conflicts.size} identities already exist or have conflicting linked assets; local content and versions are kept in full.`, 'library_archive.conflicts', { count: conflicts.size }));
  if (inTrash) warn(hostMessage('backup_warning', `${inTrash} of them are in Recently Deleted and were not imported from the backup; restore them from Recently Deleted when needed.`, 'library_archive.in_trash', { count: inTrash }));
  const locations = new Map<string,string>();
  for (const file of manifest.files) {
    const target = targetFile(file,options), source = sourceKey(file.sourcePath);
    const old = locations.get(source);
    // A study/cover path is more specific than a generic asset-table path for the same bytes.
    if (!old || file.destination.area !== 'media') locations.set(source,target);
  }
  const blobs = await readBlobs(zip,storedEntries(manifest),true);
  const owns = (value:{kind:string;id:string})=>accepted.has(identity(value.kind,value.id));
  const incoming: LibrarySnapshot = {
    schemaVersion:snapshot.schemaVersion,items:snapshot.items.filter(owns),
    collections:snapshot.collections.filter(value=>!existing.collections.some(old=>old.namespace === value.namespace && old.id === value.id)),
    memberships:snapshot.memberships.filter(owns),relations:snapshot.relations.filter(owns),
    assets:snapshot.assets.filter(value=>!existingAssets.has(value.id)),assetLinks:snapshot.assetLinks.filter(owns),
    covers:snapshot.covers.filter(owns),fileOperations:[],
  };
  const toFileUrl = options.toFileUrl ?? mediaUrl;
  for (const item of incoming.items) { relocatePayload(item.payload,locations,toFileUrl); }
  const relocatedAssetIds=new Map<string,string>();
  for (const asset of incoming.assets) {
    const originalPath=typeof asset.payload.filePath==='string'?asset.payload.filePath:null;
    relocatePayload(asset.payload,locations,toFileUrl);
    if(originalPath&&asset.id===`path:${digest(originalPath)}`&&typeof asset.payload.filePath==='string'&&asset.payload.filePath!==originalPath){const nextId=`path:${digest(asset.payload.filePath)}`;relocatedAssetIds.set(asset.id,nextId);asset.id=nextId;}
    if (typeof asset.payload.filePath === 'string' && manifest.files.some(file=>!file.sha256 && locations.get(sourceKey(file.sourcePath)) === asset.payload.filePath)) asset.payload.availability = 'missing';
  }
  for(const link of incoming.assetLinks)if(relocatedAssetIds.has(link.assetId))link.assetId=relocatedAssetIds.get(link.assetId)!;
  const relevant = referencedFiles(incoming,options.libraryDirectory);
  const wanted = new Set(relevant.map(file=>path.resolve(file.sourcePath)));
  // The recipe inputs of the imported history records; an input the archive does not carry stays named by its record.
  const listedInputs = new Map((manifest.inputs ?? []).map(input=>[input.sha256,input]));
  const inputs = [...referencedInputs(incoming.items).values()].filter(fact=>listedInputs.get(fact.sha256)?.stored);
  const journal = new Map<string,PendingFileOperation>(), releases: Array<() => void> = []; let restored = 0;
  try {
    for (const file of manifest.files) {
      const target = targetFile(file,options);
      if (!file.sha256 || !wanted.has(target)) continue;
      const bytes = blobs.get(file.sha256)!;
      await ensureDirectory(path.dirname(target),file.destination.area === 'media' ? options.userDataRoot : options.libraryDirectory);
      const journalId = `archive-restore:${digest(target)}:${file.sha256}`;
      const previous = options.repository.pendingFileOps().find(value=>value.id === journalId);
      if (previous && (previous.payload.scope !== 'library-archive-restore' || previous.payload.target !== target || previous.payload.sha256 !== file.sha256 || typeof previous.payload.temporary !== 'string' || path.dirname(previous.payload.temporary) !== path.dirname(target) || !path.basename(previous.payload.temporary).startsWith('.archive-'))) fail('restore_journal_mismatch', 'The archive restore journal does not match the current target.');
      const temporary = previous?.payload.temporary ?? path.join(path.dirname(target),`.archive-${randomUUID()}.pending`);
      const operation: PendingFileOperation = {id:journalId,action:'create',state:'pending',createdAt:previous?.createdAt ?? new Date().toISOString(),payload:{scope:'library-archive-restore',target,temporary,sha256:file.sha256,byteLength:bytes.length}};
      options.repository.putFileOperation(operation); journal.set(journalId,operation);
      // Only a temporary file already owned by this exact durable journal can be replaced after interruption.
      const flags = constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW|(previous ? constants.O_TRUNC : constants.O_EXCL);
      const handle = await fs.open(temporary,flags,0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      try { await fs.link(temporary,target); restored++; }
      catch(error:any) {
        if (error.code !== 'EEXIST') throw error;
        const local = await boundedRead(target,[await fs.realpath(options.libraryDirectory).catch(()=>''),await fs.realpath(options.userDataRoot)]);
        if (digest(local) !== file.sha256) fail('restore_target_differs', 'The restore target already has a different image; the local file was not overwritten.');
      }
      await fs.unlink(temporary);
    }
    // Content-addressed and verified on write: an input already here is kept, and an interrupted restore leaves at most
    // unreferenced inputs that the input collection removes later. Pinned until the records naming them are committed.
    for (const fact of inputs) { releases.push(pinInput(fact.sha256)); writeInput(fact,blobs.get(fact.sha256)!,inputStore(options)); restored++; }
    options.repository.importSnapshot(incoming,{requireEmpty:false});
    // A previous crash may have happened after the SQL commit; matching journal cleanup is idempotent.
    for (const operation of options.repository.pendingFileOps()) if (operation.payload.scope === 'library-archive-restore' && manifest.files.some(file=>file.sha256 === operation.payload.sha256 && targetFile(file,options) === operation.payload.target)) options.repository.completeFileOperation(operation.id);
  } catch(error) {
    for (const operation of journal.values()) options.repository.putFileOperation({...operation,state:'failed',error:error instanceof Error?error.message:'Library restore interrupted.'});
    const detail = error instanceof Error ? error.message : '';
    throw hostError('library_archive_restore_failed', `The material restore did not complete; the controlled staging and restore journal were kept, and the same archive can be retried.${detail ? ` ${detail}` : ''}`, 'library_archive.restore_failed', { detail });
  } finally { for (const release of releases) release(); }
  const missing = unavailable(manifest).length;
  if (missing) warn(hostMessage('backup_warning', `${missing} original(s) or preview(s) are unavailable in the archive; their metadata is kept and marked missing.`, 'library_archive.assets_missing', { count: missing }));
  return {present:true,imported:accepted.size,conflicts:conflicts.size,assets:restored,missing,warnings:warningDetails.map(detail=>detail.message),warningDetails};
}

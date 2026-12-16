// Library version 8 → 9: image studies become reference presets in place (migrate-v8.ts). The fixture writes a
// version-8 library exactly as the version-8 repository stored studies (records, versions, search rows, asset links,
// managed metadata, user collections, material links, Recently Deleted entries, a pending import), with 330 studies.
import { afterEach, describe, expect, it } from 'vitest';
import { runCleanupsSync } from '../../src/test-support/temp-dirs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openLibraryRepository, type LibraryRepository } from './repository';
import { assignStudyGroups, convertStudyPayload, migrateV8ToV9, renameStudyLinks, studyNamePrefix, STUDY_MIGRATION_GROUP } from './migrate-v8';
import { searchable } from './projection';
import { recoverLibraryFileOperations } from '../library-file-operations';

const roots: string[] = [], repositories: LibraryRepository[] = [];
afterEach(() => runCleanupsSync([...repositories.splice(0).map(repository => () => { try { repository.close(); } catch { /* closed */ } }), ...roots.splice(0).map(root => () => fs.rmSync(root, { recursive: true, force: true }))]));
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const pathAsset = (file: string) => `path:${sha(file)}`;
const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-${(n * 7919).toString(16).padStart(12, '0')}`;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const iso = (n: number) => new Date(T0 + n * 60_000).toISOString();

function open(options: Parameters<typeof openLibraryRepository>[0]) { const repository = openLibraryRepository(options); repositories.push(repository); return repository; }
function close(repository: LibraryRepository) { repositories.splice(repositories.indexOf(repository), 1); repository.close(); }

/** A stored study payload of the version-8 image study service. */
function studyPayload(id: string, name: string, options: { mime?: string; revision?: number; n?: number; notes?: string; sourceUrl?: string; sourceAuthor?: string; createdAt?: string; updatedAt?: string; archived?: boolean; originalName?: string; group?: string } = {}) {
  const mime = options.mime ?? 'image/png', n = options.n ?? 0;
  return {
    schemaVersion: 1, parserVersion: 1,
    study: { id, revision: options.revision ?? 1, name, sha256: sha(`original ${id}`), mimeType: mime, width: 64 + (n % 5), height: 48, byteLength: 100 + n, sourceUrl: options.sourceUrl ?? '', sourceAuthor: options.sourceAuthor ?? '', createdAt: options.createdAt ?? iso(n), updatedAt: options.updatedAt ?? iso(n), archived: options.archived ?? false, ...(options.group ? { group: options.group } : {}), metadataStatus: 'missing', metadataKind: 'unknown', sources: [], warnings: [], promptFieldCount: 0, parameterFieldCount: 0 },
    notes: options.notes ?? '', originalName: options.originalName ?? `${name}.${EXT[mime] ?? 'bin'}`, previewSha256: sha(`preview ${id}`), previewByteLength: 20 + n,
    sections: { prompts: [{ key: 'prompt', value: 'teacup' }], parameters: [], raw: {} },
  };
}
const studyRecord = (id: string, revision: number, name: string, payload: any, archived: boolean, createdAt: string, updatedAt: string) =>
  ({ schemaVersion: 1, kind: 'study', id, revision, name, archived, createdAt, updatedAt, source: { namespace: 'study', legacyId: id }, payload });

/** Writes one study as the version-8 repository did (put + project). */
function insertLiveStudy(db: DatabaseSync, library: string, id: string, revisions: Array<{ name: string; payload: any; updatedAt: string }>, archived: boolean, createdAt: string) {
  revisions.forEach((value, index) => db.prepare("INSERT INTO versions VALUES('study',?,?,?)").run(id, index + 1, JSON.stringify(studyRecord(id, index + 1, value.name, value.payload, archived, createdAt, value.updatedAt))));
  const last = revisions.at(-1)!, revision = revisions.length, record = JSON.stringify(studyRecord(id, revision, last.name, last.payload, archived, createdAt, last.updatedAt)), text = searchable(last.payload, last.name);
  db.prepare("INSERT INTO items VALUES('study',?,?,?,?,?,?,'study',?,?)").run(id, revision, last.name, archived ? 1 : 0, createdAt, last.updatedAt, record, text);
  db.prepare("INSERT INTO items_fts(kind,id,search_text) VALUES('study',?,?)").run(id, text);
  const folder = path.join(library, 'studies', id), study = last.payload.study;
  const original = { filePath: path.join(folder, `original.${EXT[study.mimeType]}`), sha256: study.sha256, width: study.width, height: study.height, byteLength: study.byteLength, mimeType: study.mimeType, availability: 'unknown' };
  const preview = { filePath: path.join(folder, 'preview.webp'), sha256: last.payload.previewSha256, byteLength: last.payload.previewByteLength, mimeType: 'image/webp', availability: 'unknown' };
  for (const [role, asset] of [['original', original], ['preview', preview]] as const) {
    db.prepare('INSERT INTO assets VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json').run(pathAsset(asset.filePath), JSON.stringify(asset));
    db.prepare("INSERT INTO asset_links VALUES('study',?,?,?)").run(id, role, pathAsset(asset.filePath));
  }
  db.prepare('INSERT INTO metadata VALUES(?,?)').run(`managed-assets:study:${id}`, JSON.stringify(['original', 'preview']));
  return { original, preview };
}

/** Names of the 330 studies: numbered series, word prefixes, file names that differ from the name, recorded groups, loose names. */
function studyName(n: number): string {
  if (n < 80) return `Veil-${n}`;
  if (n < 140) return `AH-${n}`;
  if (n < 170) return `ah_${n}`;            // the same series in another casing
  if (n < 190) return `xvi-${['cataphract', 'lancer', 'archer', 'scout'][n % 4]}${n}`;
  if (n < 230) return `voyage-${n}`;
  if (n < 250) return `anchor_char_${n}`;
  if (n < 260) return `Probe-${['a', 'b'][n % 2]}${n}`;
  if (n < 270) return `paintover_${n}`;
  if (n < 290) return `random photo ${n}`;
  if (n < 300) return `猫の参考${n}`;
  if (n < 310) return `IMG_${2000 + n}`;
  if (n === 310) return 'solo-cataphract';   // a prefix only one study has
  if (n < 320) return `My pose ${n}`;        // its file name (Kiri-<n>.png) decides
  if (n < 325) return `Veil-${n}`;           // records a group of its own, which is kept
  return `Ref sheet ${n}`;
}
const studyOptions = (n: number) => n > 310 && n < 320 ? { originalName: `Kiri-${n}.png` } : n >= 320 && n < 325 ? { group: 'Legacy群' } : {};
const groupOf = (n: number) => n < 80 ? 'Veil' : n < 170 ? 'AH' : n < 190 ? 'xvi' : n < 230 ? 'voyage' : n < 250 ? 'anchor' : n < 260 ? 'Probe' : n < 270 ? 'paintover' : n >= 300 && n < 310 ? 'IMG' : n === 310 ? 'solo' : n > 310 && n < 320 ? 'Kiri' : n >= 320 && n < 325 ? 'Legacy群' : STUDY_MIGRATION_GROUP;
const COUNT = 330;
const TRASHED = 330, PENDING = 331, CONFLICT = 7, TRASH_CONFLICT = 8;

/** A version-8 library with 330 live studies plus everything that names them. */
function fixtureV8() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-migrate-v8-')); roots.push(root);
  const library = path.join(root, 'library'), file = path.join(root, 'library.sqlite');
  // The core tables and the non-study rows come from today's repository; the version is set back to 8 below.
  const seed = open({ filePath: file, libraryDirectory: library, userDataRoot: root });
  const tagId = uuid(9001);
  seed.put('tag', tagId, { name: 'teacup', group: '', notes: '' });
  seed.putCollection({ namespace: 'user', id: 'fav', name: 'Favourites', payload: {} });
  // A reference preset that already holds the id of study CONFLICT, and one that already has group Veil.
  const presetFile = path.join(root, 'reference-presets', `${uuid(CONFLICT)}.png`);
  seed.put('reference_preset', uuid(CONFLICT), { id: uuid(CONFLICT), name: 'existing preset', group: 'Veil', kind: 'vibe', filePath: presetFile, createdAt: iso(0), infoExtracted: 1, strength: 0.6, preciseType: 'character', fidelity: 1, informationExtracted: 1, width: 8, height: 8 });
  // A note whose links name two studies (the second one is the conflicting id), in two versions.
  const noteId = uuid(9002), link = (id: string) => ({ studyId: id, sourceSha256: 'a'.repeat(64), field: 'prompt', excerpt: ' teacup ' });
  seed.put('note', noteId, { name: 'study note', group: '', notes: 'quote', links: [link(uuid(1))] });
  seed.put('note', noteId, { name: 'study note', group: '', notes: 'quote', links: [link(uuid(1)), link(uuid(CONFLICT)), { batchId: 'batch-1' }] }, { expectedRevision: 1 });
  // Recently Deleted exists (a deleted tag creates its tables).
  const deletedTag = uuid(9003); seed.put('tag', deletedTag, { name: 'deleted tag', group: '', links: [link(uuid(2))] });
  seed.trashItem('tag', deletedTag, 1, { trashId: uuid(9100), name: 'deleted tag', deletedMs: T0, expiresMs: T0 + 1e9, state: 'trashed', summary: {}, data: {} }, []);
  // A reference preset in Recently Deleted that holds the id of study TRASH_CONFLICT.
  seed.put('reference_preset', uuid(TRASH_CONFLICT), { id: uuid(TRASH_CONFLICT), name: 'deleted preset', group: '', kind: 'precise', filePath: path.join(root, 'reference-presets', `${uuid(TRASH_CONFLICT)}.png`), createdAt: iso(0), infoExtracted: 1, strength: 1, preciseType: 'style', fidelity: 1, informationExtracted: 1, width: 8, height: 8 });
  seed.trashItem('reference_preset', uuid(TRASH_CONFLICT), 1, { trashId: uuid(9104), name: 'deleted preset', deletedMs: T0, expiresMs: T0 + 1e9, state: 'trashed', summary: {}, data: {} }, []);
  close(seed);

  const db = new DatabaseSync(file);
  const files: Record<string, { original: any; preview: any }> = {};
  db.exec('BEGIN');
  for (let n = 0; n < COUNT; n++) {
    const id = uuid(n), name = studyName(n), mime = ['image/png', 'image/jpeg', 'image/webp'][n % 3], archived = n % 50 === 3, createdAt = iso(n);
    const revisions = [{ name, payload: studyPayload(id, name, { ...studyOptions(n), mime, n, createdAt, updatedAt: createdAt, archived, notes: n % 4 ? '' : `note ${n}`, sourceUrl: n % 6 ? '' : `https://example.test/${n}`, sourceAuthor: n % 9 ? '' : 'artist' }), updatedAt: createdAt }];
    if (n % 25 === 0) { const later = iso(n + 1000); revisions.push({ name, payload: studyPayload(id, name, { ...studyOptions(n), mime, n, revision: 2, createdAt, updatedAt: later, archived, notes: 'edited' }), updatedAt: later }); }
    files[id] = insertLiveStudy(db, library, id, revisions, archived, createdAt);
    // Real files for some studies: the upgrade must leave every byte where it is.
    if (n < 12) { fs.mkdirSync(path.dirname(files[id].original.filePath), { recursive: true }); fs.writeFileSync(files[id].original.filePath, `SFW original ${n}`); fs.writeFileSync(files[id].preview.filePath, `SFW preview ${n}`); }
  }
  // Two studies in the user's own collection.
  for (const n of [1, 2]) db.prepare("INSERT INTO memberships VALUES('user','fav','study',?)").run(uuid(n));
  // The note's live relations as version 8 projected them (target study).
  db.prepare("UPDATE relations SET target_kind='study',target_id=json_extract(payload_json,'$.studyId') WHERE kind='note' AND json_type(payload_json,'$.studyId')='text'").run();
  // A deleted study in Recently Deleted, member of the user collection.
  const trashedId = uuid(TRASHED), trashedPayload = studyPayload(trashedId, 'Veil-999', { n: 999 }), trashFolder = path.join(library, 'studies', trashedId);
  const original = { filePath: path.join(trashFolder, 'original.png'), sha256: trashedPayload.study.sha256, width: 64, height: 48, byteLength: trashedPayload.study.byteLength, mimeType: 'image/png', availability: 'unknown' };
  const preview = { filePath: path.join(trashFolder, 'preview.webp'), sha256: trashedPayload.previewSha256, byteLength: trashedPayload.previewByteLength, mimeType: 'image/webp', availability: 'unknown' };
  const record = JSON.stringify(studyRecord(trashedId, 1, 'Veil-999', trashedPayload, false, iso(999), iso(999)));
  db.prepare("INSERT INTO trash_entries VALUES(?,'study',?,1,'Veil-999',?,?,'trashed',?,?)").run(uuid(9101), trashedId, T0, T0 + 1e9, JSON.stringify({ files: { moved: 2 } }), JSON.stringify({
    impacts: { collections: [{ collectionId: 'user:fav', name: 'Favourites' }] },
    rows: { searchText: searchable(trashedPayload, 'Veil-999'), relations: [], memberships: [{ namespace: 'user', collection_id: 'fav' }], groups: [],
      assetLinks: [{ role: 'original', asset_id: pathAsset(original.filePath) }, { role: 'preview', asset_id: pathAsset(preview.filePath) }],
      assets: [{ id: pathAsset(original.filePath), payload_json: JSON.stringify(original) }, { id: pathAsset(preview.filePath), payload_json: JSON.stringify(preview) }],
      cover: null, metadata: [{ key: `managed-assets:study:${trashedId}`, value_json: '["original","preview"]' }] },
  }));
  db.prepare('INSERT INTO trash_versions VALUES(?,1,?)').run(uuid(9101), record);
  db.prepare("INSERT INTO trash_files VALUES(?,0,'original',?,?,NULL,'kept-failed',?,?,?)").run(uuid(9101), original.filePath, original.filePath.toLowerCase(), original.byteLength, trashFolder, original.sha256);
  db.prepare("INSERT INTO trash_files VALUES(?,1,'preview',?,?,NULL,'kept-failed',?,?,?)").run(uuid(9101), preview.filePath, preview.filePath.toLowerCase(), preview.byteLength, trashFolder, preview.sha256);
  // A deleted user collection whose member list names a study.
  db.prepare("INSERT INTO trash_entries VALUES(?,'collection','user:old',NULL,'Old',?,?,'trashed',?,?)").run(uuid(9102), T0, T0 + 1e9, JSON.stringify({ members: 1 }), JSON.stringify({ collection: { namespace: 'user', id: 'old', name: 'Old', payload: {} }, members: [{ kind: 'study', id: uuid(3) }, { kind: 'tag', id: tagId }] }));
  // An import journaled but not finished (the files were written; the record was not).
  const pendingId = uuid(PENDING), pendingFolder = path.join(library, 'studies', pendingId), originalBytes = Buffer.from('SFW pending original'), previewBytes = Buffer.from('SFW pending preview');
  fs.mkdirSync(pendingFolder, { recursive: true }); fs.writeFileSync(path.join(pendingFolder, 'original.png'), originalBytes); fs.writeFileSync(path.join(pendingFolder, 'preview.webp'), previewBytes);
  const pendingItem = { ...studyPayload(pendingId, 'voyage-777'), previewSha256: sha(previewBytes), previewByteLength: previewBytes.length };
  pendingItem.study = { ...pendingItem.study, sha256: sha(originalBytes), byteLength: originalBytes.length };
  db.prepare('INSERT INTO file_operations VALUES(?,?)').run(uuid(9200), JSON.stringify({ id: uuid(9200), action: 'create', state: 'pending', createdAt: iso(0), payload: { kind: 'study', id: pendingId, item: pendingItem, files: [{ target: path.join(pendingFolder, 'original.png'), byteLength: originalBytes.length, sha256: sha(originalBytes) }, { target: path.join(pendingFolder, 'preview.webp'), byteLength: previewBytes.length, sha256: sha(previewBytes) }] } }));
  db.exec('PRAGMA user_version = 8');
  db.exec('COMMIT');
  db.close();
  return { root, library, file, files, tagId, noteId, presetFile, trashedId, pendingId };
}
/** Every file under a folder with its digest and modification time. */
const tree = (folder: string) => Object.fromEntries(fs.readdirSync(folder, { recursive: true }).map(String).sort().map(name => { const file = path.join(folder, name), info = fs.statSync(file); return [name, info.isFile() ? `${sha(fs.readFileSync(file))}@${info.mtimeMs}` : 'dir']; }));
const raw = (file: string) => new DatabaseSync(file, { readOnly: true });
const count = (db: DatabaseSync, sql: string, ...args: any[]) => Number((db.prepare(sql).get(...args) as any).n);
const versionOf = (file: string) => { const db = raw(file); try { return Number((db.prepare('PRAGMA user_version').get() as any).user_version); } finally { db.close(); } };

describe('study group names', () => {
  it('keeps a recorded group, else takes the file name prefix (even for one study), else the name prefix, else 导入迁移', () => {
    expect(studyNamePrefix('Veil-67.png')).toBe('Veil');
    expect(studyNamePrefix('xvi-cataphract.png')).toBe('xvi');
    expect(studyNamePrefix('anchor_char_a.png')).toBe('anchor');
    expect(studyNamePrefix('猫.png')).toBeNull();
    expect(studyNamePrefix('random photo.png')).toBeNull();
    expect(Object.fromEntries(assignStudyGroups([{ id: 'only', name: 'xvi-cataphract.png' }]))).toEqual({ only: 'xvi' });
    expect(Object.fromEntries(assignStudyGroups([{ id: 'file', name: 'My pose', originalName: 'Kiri-3.png' }, { id: 'kept', name: 'Veil-1', originalName: 'Veil-1.png', group: '旧分组' }, { id: 'name', name: 'Veil-2', originalName: '猫.png' }]))).toEqual({ file: 'Kiri', kept: '旧分组', name: 'Veil' });
    const groups = assignStudyGroups([
      { id: 'a', name: 'Veil-67.png' }, { id: 'b', name: 'AH-32.png' }, { id: 'c', name: 'xvi-cataphract.png' }, { id: 'd', name: 'xvi-lancer.png' },
      { id: 'e', name: 'voyage-24.png' }, { id: 'f', name: 'anchor_char_a.png' }, { id: 'g', name: 'solo-cataphract' }, { id: 'h', name: 'random photo.png' },
      { id: 'i', name: 'ah_3' }, { id: 'j', name: 'AH-4' }, { id: 'k', name: undefined },
    ]);
    expect(Object.fromEntries(groups)).toEqual({ a: 'Veil', b: 'AH', c: 'xvi', d: 'xvi', e: 'voyage', f: 'anchor', g: 'solo', h: STUDY_MIGRATION_GROUP, i: 'AH', j: 'AH', k: STUDY_MIGRATION_GROUP });
  });

  it('converts one stored study into a valid precise reference preset whose files stay where they are', () => {
    const id = uuid(5), library = path.resolve('/fixture/library');
    const converted = convertStudyPayload(studyPayload(id, 'Veil-67', { mime: 'image/jpeg', sourceUrl: 'https://example.test/a', sourceAuthor: 'artist', notes: 'n' }), id, library);
    expect(converted).toMatchObject({ id, name: 'Veil-67', group: 'Veil', kind: 'precise', preciseType: 'character', strength: 1, fidelity: 1, infoExtracted: 1, informationExtracted: 1, width: 64, height: 48, mimeType: 'image/jpeg', sha256: sha(`original ${id}`), byteLength: 100, notes: 'n', originalName: 'Veil-67.jpg', sourceUrl: 'https://example.test/a', sourceAuthor: 'artist', filePath: path.join(library, 'studies', id, 'original.jpg') });
    expect(converted.previewImages).toEqual([{ id: 'study-preview', name: 'preview.webp', filePath: path.join(library, 'studies', id, 'preview.webp'), fileUrl: expect.stringMatching(/^nai-local:\/\/file\//), createdAt: converted.createdAt, mimeType: 'image/webp', sha256: sha(`preview ${id}`), byteLength: 20 }]);
    expect(converted).not.toHaveProperty('sections');
    expect(convertStudyPayload(studyPayload(id, 'xvi-cataphract'), id, library).group).toBe('xvi');
    expect(convertStudyPayload(studyPayload(id, 'Veil-2', { group: '旧分组' }), id, library).group).toBe('旧分组');
    expect(convertStudyPayload(studyPayload(id, 'My pose', { originalName: 'Kiri-3.png' }), id, library).group).toBe('Kiri');
    expect(convertStudyPayload(studyPayload(id, 'x'), id, library, { group: 'Mine', presetId: uuid(6) })).toMatchObject({ id: uuid(6), group: 'Mine', filePath: path.join(library, 'studies', id, 'original.png') });
    expect(() => convertStudyPayload(studyPayload(id, 'x', { mime: 'image/gif' }), id, library)).toThrow(/unsupported image format/);
    expect(() => convertStudyPayload(studyPayload('../x', 'x'), '../x', library)).toThrow(/no valid id/);
    expect(renameStudyLinks({ links: [{ studyId: 'a', field: 'f' }, { batchId: 'b' }] }, new Map([['a', 'z']]))).toEqual({ links: [{ referencePresetId: 'z', field: 'f' }, { batchId: 'b' }] });
    expect(renameStudyLinks({ links: [{ batchId: 'b' }] })).toBeNull();
  });
});

describe('library upgrade 8 → 9', () => {
  it('migrates 330 live studies, a deleted one and a pending import in place: identities, revisions, files, groups and every reference', async () => {
    const f = fixtureV8();
    const before = raw(f.file);
    const beforeAssets = new Map((before.prepare("SELECT id,role,asset_id FROM asset_links WHERE kind='study'").all() as any[]).map(row => [`${row.id}:${row.role}`, row.asset_id]));
    const beforeVersions = new Map((before.prepare("SELECT id,count(*) AS n FROM versions WHERE kind='study' GROUP BY id").all() as any[]).map(row => [row.id, Number(row.n)]));
    const beforeRevision = Number(JSON.parse((before.prepare("SELECT value_json FROM metadata WHERE key='revision'").get() as any).value_json));
    before.close();
    expect(beforeAssets.size).toBe(COUNT * 2);
    expect(() => openLibraryRepository({ filePath: f.file, readOnly: true })).toThrow(/must first be upgraded/);
    const filesBefore = tree(f.root); delete filesBefore['library.sqlite'];

    const repo = open({ filePath: f.file, libraryDirectory: f.library, userDataRoot: f.root });
    expect(versionOf(f.file)).toBe(9);
    expect(repo.libraryDirectory).toBe(path.resolve(f.library));
    expect(repo.userDataRoot).toBe(path.resolve(f.root));
    const upgrade = repo.upgrade!;
    expect(upgrade.studies).toBe(COUNT + 2);
    // Zero moves: no file in the data root was created, moved, renamed or rewritten.
    const filesAfter = tree(f.root); delete filesAfter['library.sqlite'];
    expect(filesAfter).toEqual(filesBefore);
    expect(Object.keys(filesBefore).filter(name => name.startsWith(path.join('library', 'studies')) && name.endsWith('original.png') || name.endsWith('original.jpg') || name.endsWith('original.webp'))).toHaveLength(13);
    // De-conflicted: ids held by a live and by a deleted reference preset get deterministic new UUIDs; nothing else changes id.
    const remapped = new Map(upgrade.remapped.map(value => [value.from, value.to]));
    const v5 = /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    expect([...remapped.keys()]).toEqual([uuid(CONFLICT), uuid(TRASH_CONFLICT)]);
    for (const to of remapped.values()) expect(to).toMatch(v5);
    expect(new Set(remapped.values()).size).toBe(2);
    const conflictId = remapped.get(uuid(CONFLICT))!;
    expect(repo.trashEntryFor('reference_preset', uuid(TRASH_CONFLICT))).toMatchObject({ name: 'deleted preset' });
    // The persistent id map holds only the de-conflicted studies; any other id answers itself.
    expect(repo.migratedStudyId(uuid(CONFLICT))).toBe(conflictId);
    expect(repo.migratedStudyId(uuid(TRASH_CONFLICT))).toBe(remapped.get(uuid(TRASH_CONFLICT)));
    expect(repo.migratedStudyId(uuid(1))).toBe(uuid(1));
    expect(repo.migratedStudyId('never-a-study')).toBe('never-a-study');
    const mapRows = raw(f.file);
    try { expect(count(mapRows, "SELECT count(*) AS n FROM metadata WHERE key LIKE 'migrated-study-id:%'")).toBe(2); } finally { mapRows.close(); }
    expect(repo.getRevision()).toBe(beforeRevision + 1);

    // Nothing names a study; the file is consistent.
    const db = raw(f.file);
    try {
      for (const sql of ["SELECT count(*) AS n FROM items WHERE kind='study'", "SELECT count(*) AS n FROM versions WHERE kind='study'", "SELECT count(*) AS n FROM items_fts WHERE kind='study'", "SELECT count(*) AS n FROM memberships WHERE kind='study'", "SELECT count(*) AS n FROM asset_links WHERE kind='study'", "SELECT count(*) AS n FROM relations WHERE kind='study' OR target_kind='study'", "SELECT count(*) AS n FROM trash_entries WHERE kind='study'", "SELECT count(*) AS n FROM metadata WHERE key LIKE '%:study:%'", "SELECT count(*) AS n FROM versions WHERE instr(record_json,'studyId')>0", "SELECT count(*) AS n FROM items WHERE instr(record_json,'studyId')>0", "SELECT count(*) AS n FROM trash_versions WHERE instr(record_json,'\"kind\":\"study\"')>0 OR instr(record_json,'studyId')>0", "SELECT count(*) AS n FROM trash_entries WHERE instr(data_json,'\"study\"')>0 OR instr(data_json,'studyId')>0", "SELECT count(*) AS n FROM file_operations WHERE instr(record_json,'\"kind\":\"study\"')>0"])
        expect(count(db, sql), sql).toBe(0);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(count(db, "SELECT count(*) AS n FROM items WHERE kind='reference_preset'")).toBe(COUNT + 1);
      expect(count(db, "SELECT count(*) AS n FROM items_fts WHERE kind='reference_preset'")).toBe(COUNT + 1);
    } finally { db.close(); }
    expect(repo.integrityCheck()).toBe('ok');

    // Every live study: same identity (or its remap), revisions, times, archive state; files and asset ids unchanged.
    for (let n = 0; n < COUNT; n++) {
      const oldId = uuid(n), id = remapped.get(oldId) ?? oldId, item = repo.get('reference_preset', id)!;
      const mime = ['image/png', 'image/jpeg', 'image/webp'][n % 3], folder = path.join(path.resolve(f.library), 'studies', oldId);
      expect(item, `study ${n}`).toMatchObject({ kind: 'reference_preset', id, name: studyName(n), archived: n % 50 === 3, createdAt: iso(n), revision: n % 25 === 0 ? 2 : 1, source: { namespace: 'reference_preset', legacyId: oldId } });
      expect(item.payload).toMatchObject({ id, group: groupOf(n), kind: 'precise', preciseType: 'character', strength: 1, fidelity: 1, infoExtracted: 1, informationExtracted: 1, mimeType: mime, sha256: sha(`original ${oldId}`), byteLength: 100 + n, filePath: path.join(folder, `original.${EXT[mime]}`) });
      expect(repo.readVersions('reference_preset', id)).toHaveLength(beforeVersions.get(oldId)!);
      const assets = Object.fromEntries(repo.itemAssets('reference_preset', id).map(asset => [asset.role, asset.id]));
      expect(assets).toEqual({ original: beforeAssets.get(`${oldId}:original`), 'preview:0': beforeAssets.get(`${oldId}:preview`) });
      expect(repo.memberships('reference_preset', id).filter(value => value.namespace === 'reference').map(value => value.collectionId)).toEqual([groupOf(n)]);
    }
    expect(repo.get('reference_preset', uuid(CONFLICT))!.payload).toMatchObject({ name: 'existing preset', kind: 'vibe', group: 'Veil', filePath: f.presetFile });
    expect(repo.readVersions('reference_preset', uuid(25)).map(item => item.payload.notes)).toEqual(['', 'edited']);
    expect(repo.memberships('reference_preset', uuid(1)).map(value => `${value.namespace}:${value.collectionId}`)).toEqual(['reference:Veil', 'user:fav']);

    // Groups are reference collections; the window's filters and agent lookups read them.
    expect(repo.collections('reference').map(value => value.id).sort()).toEqual(['AH', 'IMG', 'Kiri', 'Legacy群', 'Probe', 'Veil', 'anchor', 'paintover', 'solo', 'voyage', 'xvi', STUDY_MIGRATION_GROUP].sort());
    expect(repo.list({ kind: 'reference_preset', group: 'AH', includeArchived: true, limit: 500 }).total).toBe(90);
    expect(repo.list({ kind: 'reference_preset', collectionNamespace: 'reference', collectionId: 'Veil', includeArchived: true, limit: 500 }).total).toBe(81);
    expect(repo.findReferences({ group: 'xvi' }).total).toBe(20);
    expect(repo.findReferences({ selector: 'voyage-200' }).items.map(item => item.id)).toEqual([uuid(200)]);
    expect(repo.findReferences({ query: 'anchor_char_24' }).items.map(item => item.name).sort()).toEqual(['anchor_char_240', 'anchor_char_241', 'anchor_char_242', 'anchor_char_243', 'anchor_char_244', 'anchor_char_245', 'anchor_char_246', 'anchor_char_247', 'anchor_char_248', 'anchor_char_249']);
    expect(repo.findReferences({ referenceKind: 'precise', preciseType: 'character', limit: 100 }).total).toBe(COUNT - 7);

    // Material links name the presets (live record, every version, and the projected relations).
    expect(repo.get('note', f.noteId)!.payload.links).toEqual([{ referencePresetId: uuid(1), sourceSha256: 'a'.repeat(64), field: 'prompt', excerpt: ' teacup ' }, { referencePresetId: conflictId, sourceSha256: 'a'.repeat(64), field: 'prompt', excerpt: ' teacup ' }, { batchId: 'batch-1' }]);
    expect(repo.readVersions('note', f.noteId)[0].payload.links[0]).toMatchObject({ referencePresetId: uuid(1) });
    expect(repo.relations({ kind: 'note', id: f.noteId }).filter(value => value.targetKind).map(value => [value.revision, value.targetKind, value.targetId, value.payload.referencePresetId])).toEqual([[1, 'reference_preset', uuid(1), uuid(1)], [2, 'reference_preset', uuid(1), uuid(1)], [2, 'reference_preset', conflictId, conflictId]]);

    // Recently Deleted: the study entry is a reference preset entry that restores into its group and collections.
    const entry = repo.trashEntryFor('reference_preset', f.trashedId)!;
    expect(entry).toMatchObject({ kind: 'reference_preset', itemId: f.trashedId, name: 'Veil-999' });
    expect(repo.trashFiles(entry.trashId).map(file => file.role)).toEqual(['original', 'preview:0']);
    expect(repo.trashVersions(entry.trashId)[0]).toMatchObject({ kind: 'reference_preset', payload: { group: 'Veil', kind: 'precise' } });
    expect(repo.trashEntry(uuid(9102))!.data.members).toEqual([{ kind: 'reference_preset', id: uuid(3) }, { kind: 'tag', id: f.tagId }]);
    const restored = repo.restoreTrashedItem(entry.trashId);
    expect(restored.memberships.restored.sort()).toEqual(['reference:Veil', 'user:fav']);
    expect(repo.get('reference_preset', f.trashedId)).toMatchObject({ revision: 1, payload: { group: 'Veil', filePath: path.join(path.resolve(f.library), 'studies', f.trashedId, 'original.png') } });
    expect(Object.keys(Object.fromEntries(repo.itemAssets('reference_preset', f.trashedId).map(asset => [asset.role, asset.id])))).toEqual(['original', 'preview:0']);
    expect(repo.trashVersions(uuid(9100))[0].payload.links[0]).toMatchObject({ referencePresetId: uuid(2) });

    // The pending import finishes as a reference preset.
    expect(repo.pendingFileOps()[0].payload).toMatchObject({ kind: 'reference_preset', id: f.pendingId, item: { group: 'voyage', kind: 'precise' } });
    await recoverLibraryFileOperations(repo);
    expect(repo.pendingFileOps()).toEqual([]);
    expect(repo.get('reference_preset', f.pendingId)!.payload).toMatchObject({ name: 'voyage-777', group: 'voyage' });
    expect(repo.memberships('reference_preset', f.pendingId).map(value => value.collectionId)).toEqual(['voyage']);

    // A later edit of a migrated preset projects like any preset: its group membership moves; its asset ids stay.
    const edited = repo.get('reference_preset', uuid(10))!;
    repo.put('reference_preset', edited.id, { ...edited.payload, group: 'Mine', strength: 3 }, { expectedRevision: edited.revision });
    expect(repo.memberships('reference_preset', edited.id).map(value => value.collectionId)).toEqual(['Mine']);
    expect(repo.itemAssets('reference_preset', edited.id).map(asset => asset.id)).toEqual([beforeAssets.get(`${uuid(10)}:original`), beforeAssets.get(`${uuid(10)}:preview`)]);
    expect(repo.fileOwners([edited.payload.filePath]).get(edited.payload.filePath)).toEqual(new Set([`item:reference_preset:${edited.id}`]));

    // Reopening changes nothing; running the upgrade again finds no study.
    close(repo);
    const again = open({ filePath: f.file, libraryDirectory: f.library });
    expect(again.upgrade).toBeNull();
    expect(again.migratedStudyId(uuid(CONFLICT))).toBe(conflictId);
    close(again);
    const direct = new DatabaseSync(f.file);
    try { direct.exec('BEGIN IMMEDIATE'); expect(migrateV8ToV9(direct, { libraryDirectory: f.library })).toEqual({ studies: 0, remapped: [], groups: {} }); direct.exec('ROLLBACK'); } finally { direct.close(); }
  });

  it('upgrades at startup before the history tag index reads it', async () => {
    const f = fixtureV8();
    const { initializeAssetLibrary } = await import('../library-startup');
    const repository = await initializeAssetLibrary({ userDataRoot: f.root, libraryDirectory: f.library, useWorker: false });
    repositories.push(repository);
    expect(versionOf(f.file)).toBe(9);
    expect(repository.list({ kind: 'reference_preset', includeArchived: true, limit: 500 }).total).toBe(COUNT + 2);
  });

  it('without a library folder option derives <data root>/library, the folder the startup passes', () => {
    const f = fixtureV8();
    const repo = open({ filePath: f.file });
    expect(repo.libraryDirectory).toBe(path.join(path.resolve(f.root), 'library'));
    expect(repo.get('reference_preset', uuid(5))!.payload.filePath).toBe(path.join(path.resolve(f.root), 'library', 'studies', uuid(5), 'original.webp'));
  });

  it('rolls the whole upgrade back on a study it cannot convert, leaving version 8 and every row as it was', () => {
    const f = fixtureV8();
    const db = new DatabaseSync(f.file);
    const broken = JSON.parse((db.prepare("SELECT record_json FROM items WHERE kind='study' AND id=?").get(uuid(40)) as any).record_json);
    broken.payload.study.mimeType = 'image/gif';
    db.prepare("UPDATE items SET record_json=? WHERE kind='study' AND id=?").run(JSON.stringify(broken), uuid(40));
    db.prepare("UPDATE versions SET record_json=? WHERE kind='study' AND id=? AND revision=1").run(JSON.stringify(broken), uuid(40));
    const dump = () => JSON.stringify(['items', 'versions', 'relations', 'memberships', 'asset_links', 'assets', 'metadata', 'trash_entries', 'trash_versions', 'trash_files', 'file_operations', 'collections'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()));
    const snapshot = dump();
    expect(() => openLibraryRepository({ filePath: f.file, libraryDirectory: f.library })).toThrow(expect.objectContaining({ code: 'library_corrupt', message: expect.stringMatching(new RegExp(`study ${uuid(40)} records an unsupported image format`)) }));
    expect(dump()).toBe(snapshot);
    db.close();
    expect(versionOf(f.file)).toBe(8);
  });
});

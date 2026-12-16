import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { LibraryItem, LibraryPayload } from './types';
import { assetIdFor, assetPayloadFor, imagesForItem, searchable } from './projection';
import { validateLibraryPayload } from './validation';
import { hostError } from '../host-error';

/**
 * Library version 8 → 9 (2026-11): the image studies become reference presets in place.
 *
 * Every `study` item (live, in Recently Deleted, or journaled by an unfinished import) becomes a `reference_preset`
 * with the same id (a deterministic new UUID only when a reference preset already holds that id), the same revisions,
 * name, archive state and times. No file moves: the preset's `filePath` is the study's original at
 * `<library>/studies/<uuid>/original.<ext>` (derived only from the trusted library folder, the checked UUID and the
 * recorded MIME type) and its preview stays at `preview.webp` as `previewImages[0]`, so the original's asset id
 * (`path:<sha256 of the path>`) does not change. Groups come from the names (see assignStudyGroups). Every row that
 * names a study follows: versions, search text, relations (both ends), memberships, asset links and descriptions,
 * covers, managed metadata, material links (`links[].studyId` → `referencePresetId`), Recently Deleted entries,
 * versions and files, and pending file operations. Runs inside the caller's write transaction; a failure rolls the
 * whole upgrade back and leaves the file at version 8.
 */

/** Metadata key prefix of the persistent study id map: written only for a study whose id was taken (value: its new id). */
export const MIGRATED_STUDY_ID_KEY = 'migrated-study-id:';
/** The group of a migrated study whose name has no usable prefix. */
export const STUDY_MIGRATION_GROUP = '导入迁移';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const STUDY_EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const corrupt = (message: string): never => { throw hostError('library_corrupt', `Library upgrade 8 → 9 stopped; the file was not changed: ${message}`); };
const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The renderer URL form of a local file (ipc/local-media-protocol.ts toLocalMediaUrl, which readers re-derive and allow). */
const localMediaUrl = (filePath: string) => `nai-local://file/${encodeURIComponent(pathToFileURL(path.resolve(filePath)).toString())}`;

const PREFIX = /^([A-Za-z][A-Za-z0-9]{1,15})[-_]/;
/**
 * The group prefix a study file name suggests: the leading letter-led run (2–16 ASCII letters or digits) before `-` or
 * `_` (`Veil-67.png` → Veil, `AH-32.png` → AH, `xvi-cataphract.png` → xvi, `anchor_char_a.png` → anchor), even for a
 * single study; null when the name has none.
 */
export function studyNamePrefix(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  return PREFIX.exec(path.basename(name).normalize('NFC').trim())?.[1] ?? null;
}
/** A group a stored study already records (study.group or the payload's group), kept as it is. */
const recordedGroup = (payload: unknown): string | undefined => {
  if (!isObject(payload)) return undefined;
  for (const value of [isObject(payload.study) ? payload.study.group : undefined, payload.group]) if (typeof value === 'string' && value.trim() && value !== '__ungrouped') return value;
  return undefined;
};
/**
 * The group of each study: a group it already records is kept; otherwise the prefix of its file name (originalName),
 * then of its name; otherwise STUDY_MIGRATION_GROUP. Extracted prefixes are compared case-insensitively and written
 * in the casing most of these studies use (ties to the lexically smallest), so `AH-1` and `ah_2` share one group.
 * Deterministic for the same set of studies.
 */
export function assignStudyGroups(entries: ReadonlyArray<{ id: string; name?: unknown; originalName?: unknown; group?: unknown }>): Map<string, string> {
  const casings = new Map<string, Map<string, number>>();
  const found = entries.map(entry => {
    if (typeof entry.group === 'string' && entry.group.trim() && entry.group !== '__ungrouped') return { kept: entry.group };
    const prefix = studyNamePrefix(entry.originalName) ?? studyNamePrefix(entry.name);
    if (!prefix) return null;
    const key = prefix.toLowerCase(), casing = casings.get(key) ?? new Map<string, number>();
    casing.set(prefix, (casing.get(prefix) ?? 0) + 1); casings.set(key, casing);
    return { key };
  });
  const canonical = (key: string) => [...casings.get(key)!].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0][0];
  return new Map(entries.map((entry, index) => {
    const value = found[index];
    return [entry.id, !value ? STUDY_MIGRATION_GROUP : 'kept' in value ? value.kept! : canonical(value.key!)];
  }));
}

/**
 * The reference preset payload of a stored study payload (`{ study: StudySummary, notes, originalName?, previewSha256,
 * previewByteLength, … }`). `id` is the study's id (its folder under `<libraryDirectory>/studies`); options.presetId is
 * the preset's id when it differs (an id taken by an existing preset), options.group its group (default: a group the
 * study records, else the prefix of its file name or name, else STUDY_MIGRATION_GROUP). Defaults: precise, character, strength / fidelity / information extracted 1. The parsed prompt
 * sections are not kept (they are derived from the original, which stays). Throws library_corrupt for a payload that
 * does not describe a study original.
 */
export function convertStudyPayload(payload: LibraryPayload, id: string, libraryDirectory: string, options: { group?: string; presetId?: string } = {}): LibraryPayload {
  if (typeof id !== 'string' || !UUID.test(id)) return corrupt(`study ${JSON.stringify(id)} has no valid id`);
  const presetId = options.presetId ?? id;
  if (!UUID.test(presetId)) return corrupt(`study ${id} was given an invalid preset id`);
  const study = isObject(payload) ? payload.study : undefined;
  if (!isObject(study)) return corrupt(`study ${id} has no study record`);
  const extension = STUDY_EXTENSIONS[study.mimeType];
  if (!extension) return corrupt(`study ${id} records an unsupported image format`);
  if (typeof libraryDirectory !== 'string' || !path.isAbsolute(path.resolve(libraryDirectory))) return corrupt('the library folder is unknown');
  const folder = path.join(path.resolve(libraryDirectory), 'studies', id), filePath = path.join(folder, `original.${extension}`);
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
  const name = text(study.name) ?? text(payload.originalName) ?? presetId;
  const createdAt = text(study.createdAt) ?? text(study.updatedAt) ?? '1970-01-01T00:00:00.000Z';
  const dimension = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
  const group = options.group ?? assignStudyGroups([{ id, name: study.name, originalName: payload.originalName, group: recordedGroup(payload) }]).get(id)!;
  const previewPath = path.join(folder, 'preview.webp');
  const converted: LibraryPayload = {
    id: presetId, name, group, kind: 'precise', filePath, fileUrl: localMediaUrl(filePath), createdAt,
    infoExtracted: 1, strength: 1, preciseType: 'character', fidelity: 1, informationExtracted: 1,
    width: dimension(study.width), height: dimension(study.height),
    notes: typeof payload.notes === 'string' ? payload.notes : '',
    mimeType: study.mimeType,
    ...(typeof study.sha256 === 'string' && SHA256.test(study.sha256) ? { sha256: study.sha256 } : {}),
    ...(Number.isSafeInteger(study.byteLength) && study.byteLength > 0 ? { byteLength: study.byteLength } : {}),
    ...(text(payload.originalName) ? { originalName: payload.originalName } : {}),
    ...(text(study.sourceUrl) ? { sourceUrl: study.sourceUrl } : {}),
    ...(text(study.sourceAuthor) ? { sourceAuthor: study.sourceAuthor } : {}),
    ...(typeof payload.previewSha256 === 'string' && SHA256.test(payload.previewSha256) ? {
      previewImages: [{ id: 'study-preview', name: 'preview.webp', filePath: previewPath, fileUrl: localMediaUrl(previewPath), createdAt, mimeType: 'image/webp', sha256: payload.previewSha256, ...(Number.isSafeInteger(payload.previewByteLength) && payload.previewByteLength > 0 ? { byteLength: payload.previewByteLength } : {}) }],
    } : {}),
  };
  try { validateLibraryPayload('reference_preset', converted); }
  catch (error: any) { return corrupt(`study ${id} does not convert to a valid reference preset (${error?.message ?? error})`); }
  return converted;
}

/**
 * A payload whose material links name studies (`links[].studyId`) with those links naming reference presets
 * (`referencePresetId`, mapped through `ids`); null when it has none.
 */
export function renameStudyLinks(payload: LibraryPayload, ids: ReadonlyMap<string, string> = new Map()): LibraryPayload | null {
  if (!isObject(payload) || !Array.isArray(payload.links) || !payload.links.some(link => isObject(link) && 'studyId' in link)) return null;
  return { ...payload, links: payload.links.map(link => isObject(link) && 'studyId' in link ? renameStudyLink(link, ids) : link) };
}
function renameStudyLink(link: Record<string, any>, ids: ReadonlyMap<string, string>) {
  return Object.fromEntries(Object.entries(link).map(([key, value]) => key === 'studyId' ? ['referencePresetId', typeof value === 'string' ? ids.get(value) ?? value : value] : [key, value]));
}
/** A deterministic UUID (version-5 form) for a study whose id a reference preset already holds; seed is `<old id>:<attempt>`. */
export function derivedUuid(seed: string) {
  const hex = createHash('sha256').update(`mcp-for-novelai:study→reference_preset:${seed}`).digest('hex').split('');
  hex[12] = '5'; hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20, 32)}`;
}

export interface MigrationV8Result {
  /** Studies converted (live, in Recently Deleted and pending imports). */
  studies: number;
  /** Study ids that a reference preset already held, with the id each one got. */
  remapped: Array<{ from: string; to: string }>;
  /** Group of every converted study (by its new id). */
  groups: Record<string, string>;
}

/** Runs inside the caller's BEGIN IMMEDIATE on a version-8 library; the caller sets user_version afterwards. */
export function migrateV8ToV9(db: DatabaseSync, context: { libraryDirectory: string }): MigrationV8Result {
  const libraryDirectory = path.resolve(context.libraryDirectory);
  const tableExists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const hasTrash = tableExists('trash_entries') && tableExists('trash_versions') && tableExists('trash_files');
  const parse = (text: unknown, where: string): any => { try { return JSON.parse(String(text)); } catch { return corrupt(`${where} is not valid JSON`); } };
  const json = (value: unknown) => JSON.stringify(value);

  // ---------------------------------------------------------------- the studies and their new identities
  /** What each study's group is decided from: its name, its file name and a group it already records. */
  const names = new Map<string, unknown>(), groupFacts = new Map<string, { originalName?: unknown; group?: unknown }>();
  const noteFacts = (id: string, payload: unknown) => { if (isObject(payload)) groupFacts.set(id, { originalName: payload.originalName, group: recordedGroup(payload) }); };
  const liveIds = (db.prepare("SELECT id,name,record_json FROM items WHERE kind='study' ORDER BY id").all() as any[]).map(row => { names.set(String(row.id), row.name); noteFacts(String(row.id), parse(row.record_json, `study ${row.id}`)?.payload); return String(row.id); });
  const orphanIds = (db.prepare("SELECT DISTINCT id FROM versions WHERE kind='study' AND NOT EXISTS(SELECT 1 FROM items i WHERE i.kind='study' AND i.id=versions.id) ORDER BY id").all() as any[]).map(row => String(row.id));
  for (const id of orphanIds) { const record = parse((db.prepare("SELECT record_json FROM versions WHERE kind='study' AND id=? ORDER BY revision DESC LIMIT 1").get(id) as any).record_json, `study ${id}`); names.set(id, record?.name); noteFacts(id, record?.payload); }
  const trashed = hasTrash ? (db.prepare("SELECT id,item_id,name FROM trash_entries WHERE kind='study' ORDER BY item_id").all() as any[]) : [];
  for (const row of trashed) {
    names.set(String(row.item_id), row.name);
    const last: any = db.prepare('SELECT record_json FROM trash_versions WHERE trash_id=? ORDER BY revision DESC LIMIT 1').get(row.id);
    if (last) noteFacts(String(row.item_id), parse(last.record_json, `deleted study ${row.item_id}`)?.payload);
  }
  const operations = (db.prepare('SELECT id,record_json FROM file_operations ORDER BY id').all() as any[]).map(row => ({ id: String(row.id), record: parse(row.record_json, `file operation ${row.id}`) }));
  const studyOperations = operations.filter(operation => operation.record?.payload?.kind === 'study');
  for (const operation of studyOperations) { const id = String(operation.record.payload.id); names.set(id, operation.record.payload.item?.study?.name); noteFacts(id, operation.record.payload.item); }
  const studyIds = [...names.keys()].sort();
  for (const id of studyIds) if (!UUID.test(id)) corrupt(`study ${JSON.stringify(id)} has no valid id`);

  const taken = new Set<string>([
    ...(db.prepare("SELECT id FROM items WHERE kind='reference_preset' UNION SELECT id FROM versions WHERE kind='reference_preset'").all() as any[]).map(row => String(row.id)),
    ...(hasTrash ? (db.prepare("SELECT item_id FROM trash_entries WHERE kind='reference_preset'").all() as any[]).map(row => String(row.item_id)) : []),
    ...operations.filter(operation => operation.record?.payload?.kind === 'reference_preset' && typeof operation.record.payload.id === 'string').map(operation => String(operation.record.payload.id)),
  ]);
  const conflicting = studyIds.filter(id => taken.has(id));
  for (const id of studyIds) taken.add(id);
  const ids = new Map<string, string>(studyIds.map(id => [id, id]));
  for (const id of conflicting) {
    let attempt = 0, next = derivedUuid(`${id}:${attempt}`);
    while (taken.has(next)) next = derivedUuid(`${id}:${++attempt}`);
    taken.add(next); ids.set(id, next);
    // Old references outside the library (queue recipes on disk: ref { kind: 'study', id }) resolve through this after restarts.
    db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(`${MIGRATED_STUDY_ID_KEY}${id}`, JSON.stringify(next));
  }
  const groups = assignStudyGroups(studyIds.map(id => ({ id, name: names.get(id), ...groupFacts.get(id) })));
  const newId = (id: string) => ids.get(id) ?? id;
  const convertRecord = (record: LibraryItem, oldId: string): LibraryItem => {
    if (!isObject(record) || record.kind !== 'study' as string || record.id !== oldId) return corrupt(`a version of study ${oldId} names another item`);
    return { ...record, kind: 'reference_preset', id: newId(oldId), source: { namespace: 'reference_preset', legacyId: oldId }, payload: convertStudyPayload(record.payload, oldId, libraryDirectory, { group: groups.get(oldId), presetId: newId(oldId) }) };
  };
  const group = (oldId: string) => groups.get(oldId)!;
  const membershipOf = (oldId: string) => ({ namespace: 'reference', collectionId: group(oldId), kind: 'reference_preset', id: newId(oldId) });
  const groupPayload = (name: string) => json({ id: name, name });
  /** The asset rows a converted current version links, by role. */
  const projected = (item: LibraryItem) => imagesForItem(item, libraryDirectory).map(({ role, image }) => ({ role, assetId: assetIdFor(image.filePath), payload: assetPayloadFor(image) }));
  const MANAGED_STUDY_ROLES = new Set(['original', 'preview']);

  // ---------------------------------------------------------------- live studies (and versions left without an item)
  const putFts = (kind: string, id: string, text: string) => { db.prepare('DELETE FROM items_fts WHERE kind=? AND id=?').run(kind, id); db.prepare('INSERT INTO items_fts(kind,id,search_text) VALUES(?,?,?)').run(kind, id, text); };
  for (const oldId of [...liveIds, ...orphanIds]) {
    const id = newId(oldId), versions = db.prepare("SELECT revision,record_json FROM versions WHERE kind='study' AND id=? ORDER BY revision").all(oldId) as any[];
    const converted = new Map<string, string>();
    for (const row of versions) {
      const record = convertRecord(parse(row.record_json, `study ${oldId} revision ${row.revision}`), oldId);
      if (record.revision !== Number(row.revision)) corrupt(`study ${oldId} revision ${row.revision} records another revision`);
      const encoded = json(record); converted.set(String(row.record_json), encoded);
      db.prepare("INSERT INTO versions VALUES('reference_preset',?,?,?)").run(id, row.revision, encoded);
    }
    const itemRow: any = db.prepare("SELECT * FROM items WHERE kind='study' AND id=?").get(oldId);
    if (itemRow) {
      const encoded = converted.get(String(itemRow.record_json)) ?? json(convertRecord(parse(itemRow.record_json, `study ${oldId}`), oldId));
      const item: LibraryItem = JSON.parse(encoded), text = searchable(item.payload, item.name);
      db.prepare("INSERT INTO items VALUES('reference_preset',?,?,?,?,?,?,?,?,?)").run(id, itemRow.revision, itemRow.name, itemRow.archived, itemRow.created_at, itemRow.updated_at, 'reference_preset', encoded, text);
      putFts('reference_preset', id, text);
      // Children follow before the old row goes (its delete would cascade them).
      for (const table of ['memberships', 'asset_links', 'covers']) db.prepare(`UPDATE ${table} SET kind='reference_preset',id=? WHERE kind='study' AND id=?`).run(id, oldId);
      const oldRoles: string[] = (() => { const row: any = db.prepare('SELECT value_json FROM metadata WHERE key=?').get(`managed-assets:study:${oldId}`); return row ? parse(row.value_json, 'managed asset roles') : []; })();
      const images = projected(item);
      for (const role of new Set([...oldRoles, ...MANAGED_STUDY_ROLES])) if (!images.some(image => image.role === role)) db.prepare("DELETE FROM asset_links WHERE kind='reference_preset' AND id=? AND role=?").run(id, role);
      for (const image of images) {
        db.prepare('INSERT INTO assets VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json').run(image.assetId, json(image.payload));
        db.prepare("INSERT INTO asset_links VALUES('reference_preset',?,?,?) ON CONFLICT(kind,id,role) DO UPDATE SET asset_id=excluded.asset_id").run(id, image.role, image.assetId);
      }
      db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(`managed-assets:reference_preset:${id}`, json(images.map(image => image.role)));
      db.prepare('INSERT OR IGNORE INTO collections VALUES(?,?,?,?)').run('reference', group(oldId), group(oldId), groupPayload(group(oldId)));
      db.prepare('INSERT OR IGNORE INTO memberships VALUES(?,?,?,?)').run('reference', group(oldId), 'reference_preset', id);
      db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(`managed-membership:reference_preset:${id}`, json(membershipOf(oldId)));
      db.prepare("DELETE FROM items WHERE kind='study' AND id=?").run(oldId);
    }
    db.prepare("DELETE FROM items_fts WHERE kind='study' AND id=?").run(oldId);
    db.prepare("DELETE FROM versions WHERE kind='study' AND id=?").run(oldId);
    db.prepare("UPDATE relations SET kind='reference_preset',id=? WHERE kind='study' AND id=?").run(id, oldId);
    for (const prefix of ['managed-assets', 'managed-membership']) db.prepare('DELETE FROM metadata WHERE key=?').run(`${prefix}:study:${oldId}`);
  }

  // ---------------------------------------------------------------- what names a study: relations and material links
  for (const row of db.prepare("SELECT DISTINCT target_id FROM relations WHERE target_kind='study'").all() as any[]) db.prepare("UPDATE relations SET target_kind='reference_preset',target_id=? WHERE target_kind='study' AND target_id IS ?").run(row.target_id === null ? null : newId(String(row.target_id)), row.target_id);
  for (const row of db.prepare(`SELECT kind,id,revision,ordinal,payload_json FROM relations WHERE instr(payload_json,'"studyId"')>0`).all() as any[]) {
    const payload = parse(row.payload_json, 'a relation');
    if (!isObject(payload) || !('studyId' in payload)) continue;
    db.prepare('UPDATE relations SET payload_json=? WHERE kind=? AND id=? AND revision=? AND ordinal=?').run(json(renameStudyLink(payload, ids)), row.kind, row.id, row.revision, row.ordinal);
  }
  for (const row of db.prepare(`SELECT kind,id,revision,record_json FROM versions WHERE instr(record_json,'"studyId"')>0`).all() as any[]) {
    const record = parse(row.record_json, `${row.kind} ${row.id}`), payload = renameStudyLinks(record.payload, ids);
    if (payload) db.prepare('UPDATE versions SET record_json=? WHERE kind=? AND id=? AND revision=?').run(json({ ...record, payload }), row.kind, row.id, row.revision);
  }
  for (const row of db.prepare(`SELECT kind,id,name,record_json FROM items WHERE instr(record_json,'"studyId"')>0`).all() as any[]) {
    const record = parse(row.record_json, `${row.kind} ${row.id}`), payload = renameStudyLinks(record.payload, ids);
    if (!payload) continue;
    const text = searchable(payload, String(row.name));
    db.prepare('UPDATE items SET record_json=?,search_text=? WHERE kind=? AND id=?').run(json({ ...record, payload }), text, row.kind, row.id);
    putFts(String(row.kind), String(row.id), text);
  }

  // ---------------------------------------------------------------- Recently Deleted
  if (hasTrash) {
    const mapRefs = (value: any): any => {
      if (Array.isArray(value)) return value.map(mapRefs);
      if (!isObject(value)) return value;
      const out: Record<string, any> = {};
      for (const [key, child] of Object.entries(value)) {
        if (key === 'studyId') out.referencePresetId = typeof child === 'string' ? newId(child) : child;
        else out[key] = mapRefs(child);
      }
      if (out.kind === 'study' && typeof out.id === 'string') { out.kind = 'reference_preset'; out.id = newId(out.id); }
      return out;
    };
    const mapRelationRow = (row: any) => {
      const payload = parse(row.payload_json, 'a deleted relation');
      return { ...row, ...(row.target_kind === 'study' ? { target_kind: 'reference_preset', target_id: row.target_id === null ? null : newId(String(row.target_id)) } : {}), payload_json: isObject(payload) && 'studyId' in payload ? json(renameStudyLink(payload, ids)) : row.payload_json };
    };
    const renameRecordLinks = (encoded: string) => { const record = parse(encoded, 'a deleted record'), payload = renameStudyLinks(record?.payload, ids); return payload ? json({ ...record, payload }) : encoded; };
    for (const entry of db.prepare('SELECT * FROM trash_entries ORDER BY id').all() as any[]) {
      const data = parse(entry.data_json, `Recently Deleted entry ${entry.id}`);
      const { rows, ...rest } = isObject(data) ? data : corrupt(`Recently Deleted entry ${entry.id} has no data`);
      const nextData: Record<string, any> = mapRefs(rest);
      let nextRows = rows;
      if (isObject(rows)) {
        nextRows = { ...rows, relations: Array.isArray(rows.relations) ? rows.relations.map(mapRelationRow) : rows.relations, ...(typeof rows.itemRecordJson === 'string' ? { itemRecordJson: renameRecordLinks(rows.itemRecordJson) } : {}) };
        if (typeof rows.searchText === 'string' && typeof rows.itemRecordJson === 'string' && nextRows.itemRecordJson !== rows.itemRecordJson) { const record = JSON.parse(nextRows.itemRecordJson); nextRows.searchText = searchable(record.payload, record.name); }
      }
      let kind = String(entry.kind), itemId = String(entry.item_id);
      if (kind === 'study') {
        const oldId = itemId; kind = 'reference_preset'; itemId = newId(oldId);
        let current: LibraryItem | null = null;
        for (const version of db.prepare('SELECT revision,record_json FROM trash_versions WHERE trash_id=? ORDER BY revision').all(entry.id) as any[]) {
          current = convertRecord(parse(version.record_json, `deleted study ${oldId}`), oldId);
          db.prepare('UPDATE trash_versions SET record_json=? WHERE trash_id=? AND revision=?').run(json(current), entry.id, version.revision);
        }
        if (!current || !isObject(nextRows)) return corrupt(`Recently Deleted study ${oldId} has no captured versions`);
        if (typeof nextRows.itemRecordJson === 'string') current = convertRecord(parse(nextRows.itemRecordJson, `deleted study ${oldId}`), oldId);
        const images = projected(current), roles = new Set(images.map(image => image.role)), ids2 = new Set(images.map(image => image.assetId));
        const g = group(oldId), metadataKeys = new Set([`managed-assets:study:${oldId}`, `managed-membership:study:${oldId}`]);
        nextRows = {
          ...nextRows,
          ...(typeof nextRows.itemRecordJson === 'string' ? { itemRecordJson: json(current) } : {}),
          searchText: searchable(current.payload, current.name),
          memberships: [...(Array.isArray(nextRows.memberships) ? nextRows.memberships : []).filter((row: any) => !(row.namespace === 'reference' && row.collection_id === g)), { namespace: 'reference', collection_id: g }],
          groups: [...(Array.isArray(nextRows.groups) ? nextRows.groups : []).filter((row: any) => !(row.namespace === 'reference' && row.id === g)), { namespace: 'reference', id: g, name: g, payload_json: groupPayload(g) }],
          assetLinks: [...(Array.isArray(nextRows.assetLinks) ? nextRows.assetLinks : []).filter((row: any) => !MANAGED_STUDY_ROLES.has(row.role) && !roles.has(row.role)), ...images.map(image => ({ role: image.role, asset_id: image.assetId }))].sort((a: any, b: any) => a.role < b.role ? -1 : a.role > b.role ? 1 : 0),
          assets: [...(Array.isArray(nextRows.assets) ? nextRows.assets : []).filter((row: any) => !ids2.has(row.id)), ...[...new Map(images.map(image => [image.assetId, { id: image.assetId, payload_json: json(image.payload) }])).values()]].sort((a: any, b: any) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          metadata: [...(Array.isArray(nextRows.metadata) ? nextRows.metadata : []).filter((row: any) => !metadataKeys.has(row.key)),
            { key: `managed-membership:reference_preset:${itemId}`, value_json: json(membershipOf(oldId)) },
            { key: `managed-assets:reference_preset:${itemId}`, value_json: json(images.map(image => image.role)) }],
        };
        db.prepare("UPDATE trash_files SET role='preview:0' WHERE trash_id=? AND role='preview'").run(entry.id);
      } else for (const version of db.prepare(`SELECT revision,record_json FROM trash_versions WHERE trash_id=? AND instr(record_json,'"studyId"')>0`).all(entry.id) as any[]) {
        const encoded = renameRecordLinks(String(version.record_json));
        if (encoded !== version.record_json) db.prepare('UPDATE trash_versions SET record_json=? WHERE trash_id=? AND revision=?').run(encoded, entry.id, version.revision);
      }
      const encoded = json(rows === undefined ? nextData : { ...nextData, rows: nextRows }), summary = json(mapRefs(parse(entry.summary_json, `Recently Deleted entry ${entry.id}`)));
      if (kind !== entry.kind || itemId !== entry.item_id || encoded !== entry.data_json || summary !== entry.summary_json)
        db.prepare('UPDATE trash_entries SET kind=?,item_id=?,data_json=?,summary_json=? WHERE id=?').run(kind, itemId, encoded, summary, entry.id);
    }
  }

  // ---------------------------------------------------------------- unfinished study imports
  for (const operation of studyOperations) {
    const payload = operation.record.payload, oldId = String(payload.id);
    const item = convertStudyPayload(payload.item, oldId, libraryDirectory, { group: group(oldId), presetId: newId(oldId) });
    const next = { ...operation.record, payload: { ...payload, kind: 'reference_preset', id: newId(oldId), item } };
    db.prepare('UPDATE file_operations SET record_json=? WHERE id=?').run(json(next), operation.id);
  }

  // ---------------------------------------------------------------- nothing names a study any more
  db.prepare("DELETE FROM metadata WHERE key LIKE 'managed-%:study:%'").run();
  const left: Array<[string, string]> = [
    ['items', "SELECT count(*) AS n FROM items WHERE kind='study'"], ['versions', "SELECT count(*) AS n FROM versions WHERE kind='study'"],
    ['search text', "SELECT count(*) AS n FROM items_fts WHERE kind='study'"], ['memberships', "SELECT count(*) AS n FROM memberships WHERE kind='study'"],
    ['asset links', "SELECT count(*) AS n FROM asset_links WHERE kind='study'"], ['covers', "SELECT count(*) AS n FROM covers WHERE kind='study'"],
    ['relations', "SELECT count(*) AS n FROM relations WHERE kind='study' OR target_kind='study' OR instr(payload_json,'\"studyId\"')>0"],
    ['material links', "SELECT count(*) AS n FROM versions WHERE instr(record_json,'\"studyId\"')>0"],
    ['file operations', "SELECT count(*) AS n FROM file_operations WHERE json_extract(record_json,'$.payload.kind')='study'"],
    ...(hasTrash ? [['Recently Deleted', "SELECT count(*) AS n FROM trash_entries WHERE kind='study'"], ['deleted versions', "SELECT count(*) AS n FROM trash_versions WHERE json_extract(record_json,'$.kind')='study' OR instr(record_json,'\"studyId\"')>0"]] as Array<[string, string]> : []),
  ];
  for (const [label, sql] of left) if (Number((db.prepare(sql).get() as any).n) !== 0) corrupt(`${label} still name a study`);
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) corrupt(`${violations.length} foreign key violation(s) after the upgrade`);
  return { studies: studyIds.length, remapped: conflicting.map(id => ({ from: id, to: newId(id) })), groups: Object.fromEntries(studyIds.map(id => [newId(id), group(id)])) };
}

/** Manage reference presets through asset_library. Mutations use the exact revision just selected. */
import path from 'node:path';
import { CliUsageError } from './cli-spec.mjs';
import { capturedSlot, imagePath, lookupReference, referencePage } from './cli-image-inputs.mjs';
import { referenceKindOf, referenceWireType } from './recipe-queue.mjs';

const usage = message => { throw new CliUsageError(message); };
const defined = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const kind = 'reference_preset';

function patchFor(o, current) {
  if (o.vibe && o.precise) usage('Choose --vibe or --precise.');
  if (o['same-outfit'] && o['no-same-outfit']) usage('Choose --same-outfit or --no-same-outfit.');
  const referenceKind = o.vibe ? 'vibe' : o.precise || !current ? 'precise' : undefined;
  const patch = defined({ name: o.name, group: o.group, notes: o.notes, referenceKind,
    strength: o.strength ?? (current ? undefined : 1), fidelity: o.fidelity, infoExtracted: o['info-extracted'],
    sourceUrl: o['source-url'], sourceAuthor: o['source-author'] });
  const same = o['same-outfit'] ? true : o['no-same-outfit'] ? false : undefined;
  const vibe = (referenceKind ?? current.referenceKind) === 'vibe';
  if (vibe && (o.type || same !== undefined)) usage('Use --precise for --type or an outfit preference.');
  if (vibe && (patch.strength ?? current?.strength) > 1) usage('Vibe strength is 0–1. Set --strength when switching from a stronger precise preset.');
  if (!vibe && (!current || o.type || same !== undefined)) {
    const type = o.type ?? referenceKindOf(current?.preciseType ?? 'character')[0];
    if (same !== undefined && !['character', 'character_style'].includes(type)) usage('--same-outfit / --no-same-outfit are for character and character_style.');
    patch.preciseType = referenceWireType(type, same);
  }
  return patch;
}

async function add(ctx, call) {
  const { positionals: { file }, options: o } = ctx;
  const from = o['from-history'], input = o['from-input'];
  if ([file, from, input].filter(value => value !== undefined).length !== 1) usage('Give exactly one file, --from-history <id> or --from-input <id> --slot <slot>.');
  if ((input !== undefined) !== (o.slot !== undefined)) usage('--from-input and --slot go together.');
  const patch = patchFor(o);
  let image;
  if (file !== undefined) {
    const absolute = imagePath(file, ctx.cwd);
    patch.name ??= path.parse(absolute).name;
    image = { kind: 'inbox', file: ctx.session.registerLocalFile(absolute), originalName: path.basename(absolute) };
  } else {
    if (input !== undefined && !/^(source|reference(:\d+)?)$/.test(o.slot)) usage('--slot takes source or reference[:index].');
    const history = await call({ action: 'read', kind: 'history', id: from ?? input });
    const { id, revision, assetId } = history;
    if (from !== undefined) {
      image = { kind: 'history', id, revision, assetId };
      patch.name ??= history.name || id;
    } else {
      const [slot, number] = o.slot.split(':');
      const index = slot === 'reference' ? Number(number ?? 0) : undefined;
      const captured = capturedSlot(history, slot, index);
      image = defined({ kind: 'history_input', id, revision, slot, index, sha256: captured.sha256 });
      patch.name ??= captured.origin?.name || `${history.name || id} ${o.slot}`;
    }
  }
  return call({ action: 'create', kind, image, patch });
}

export async function runRef(ctx, call, saveImage) {
  const { key, options: o, positionals: { ref } } = ctx;
  if (key === 'ref add') return add(ctx, call);
  if (key === 'ref list') {
    const filter = !o.type ? {} : o.type === 'vibe' ? { referenceKind: 'vibe' } : { referenceKind: 'precise', preciseType: referenceWireType(o.type) };
    return referencePage(call, defined({ query: o.query, group: o.group, ...filter, includeArchived: o.archived, offset: o.offset, limit: o.limit ?? (o.all ? 100 : undefined) }), o.all);
  }
  if (o.archive && o.unarchive) usage('Choose --archive or --unarchive.');
  if (o.thumb && o.original) usage('Choose --thumb or --original.');
  const current = await lookupReference(call, ref, key === 'ref set' ? o['in-group'] : o.group, { includeArchived: true });
  const { id, revision } = current;
  const identity = { kind, id, revision };
  const mutate = (command, fields, expectedRevision = revision) => call({ action: 'mutate', command, items: [{ kind, id, expectedRevision }], ...fields });
  if (key === 'ref save') return saveImage({ action: 'image', ...identity, variant: o.thumb ? 'thumbnail' : 'original' }, `reference-${id}`);
  if (key === 'ref show') {
    const detail = await call({ action: 'read', ...identity });
    const uses = await call({ action: 'uses', ...identity, includeArchived: true, limit: 1 });
    return { ...detail, uses: uses.total };
  }
  if (key === 'ref uses') return call(defined({ action: 'uses', ...identity, offset: o.offset, limit: o.limit, includeArchived: o.archived }));
  if (key === 'ref rm') {
    const receipt = await mutate('delete', defined({ preview: o.preview }));
    return defined({ ...receipt, trashId: receipt.deleted[0]?.trashId });
  }
  const patch = patchFor(o, current);
  const edit = Object.keys(patch).length > 0;
  if (!edit && !o.archive && !o.unarchive) usage('nai ref set needs at least one change.');
  const updated = edit ? await mutate('update', { patch }) : null;
  if (!o.archive && !o.unarchive) return updated;
  // An update advances the item revision, not necessarily by the same amount as the library revision.
  return mutate('archive', { patch: { archived: Boolean(o.archive) } }, updated ? updated.items[0].revision : revision);
}

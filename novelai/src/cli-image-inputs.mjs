/** CLI-only shorthand. The MCP server sees exact identities and per-session names, never a local path. */
import path from 'node:path';
import { homedir } from 'node:os';
import { CliUsageError } from './cli-spec.mjs';
import { MAX_REFERENCES, referenceCapability, referenceKindOf } from './recipe-queue.mjs';

const usage = (message, code) => { throw new CliUsageError(message, code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim();
const options = ['type', 'strength', 'sameOutfit', 'fidelity'];

export function imagePath(file, base) {
  if (!text(file)) usage('An image file needs a nonempty path.');
  return (file.startsWith('~/') || (process.platform === 'win32' && file.startsWith('~\\'))) ? path.join(homedir(), file.slice(2)) : path.resolve(base, file);
}

/** Flags are relative to the shell, including a file inside an inline JSON object. */
export function imageFlag(raw, cwd) {
  if (!text(raw)) usage('An image specification cannot be empty.');
  if (raw.trimStart().startsWith('{')) {
    let value;
    try { value = JSON.parse(raw); } catch { usage(`Invalid image JSON: ${raw}`); }
    const image = value.image ?? value;
    if (image.file !== undefined && !image.kind) image.file = imagePath(image.file, cwd);
    return value;
  }
  if (raw.startsWith('history:')) return { history: raw.slice(8) };
  if (raw.startsWith('ref:')) {
    const name = raw.slice(4), slash = name.indexOf('/');
    return slash < 0 ? { ref: name } : { group: name.slice(0, slash), ref: name.slice(slash + 1) };
  }
  if (raw.startsWith('file:')) return { file: imagePath(raw.slice(5), cwd) };
  return /[\\/]|\.(png|jpe?g|webp)$/i.test(raw) ? { file: imagePath(raw, cwd) } : { ref: raw };
}

export async function referencePage(call, fields, all = false) {
  const query = { action: 'find-references', ...fields };
  const first = await call(query);
  if (!all || !first.hasMore) return first;
  const items = [...first.items];
  let page = first;
  while (page.hasMore) {
    if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= page.offset) usage('The reference list did not advance.', 'invalid_response');
    page = await call({ ...query, offset: page.nextOffset });
    if (page.revision !== first.revision) usage('Reference library changed while paging. List it again.', 'library_changed');
    items.push(...page.items);
  }
  return { ...first, items, hasMore: false, nextOffset: null };
}

/** Prefer an ID over the same text as a name. A repeated name must be qualified, never silently pick the first. */
export async function lookupReference(call, selector, group, { includeArchived = false, revision } = {}) {
  if (!text(selector)) usage('A reference needs an exact name or ID.');
  const { items } = await referencePage(call, { selector, ...(group !== undefined && { group }), ...(includeArchived && { includeArchived }), limit: 100 }, true);
  const rows = items.filter(item => group === undefined || item.group === group);
  let row = rows.find(item => item.id === selector);
  if (!row) {
    const names = rows.filter(item => item.name === selector);
    if (!names.length) usage(`No reference has the exact name or ID ${JSON.stringify(selector)}. Try nai ref list.`, 'reference_not_found');
    if (names.length > 1) usage(`Ambiguous reference ${JSON.stringify(selector)}. Select by ID or group: ${names.map(item => `${item.id} (group ${JSON.stringify(item.group)})`).join(', ')}.`, 'reference_ambiguous');
    row = names[0];
  }
  if (revision === undefined || row.revision === revision) return row;
  const { item } = await call({ action: 'read', kind: 'reference_preset', id: row.id, revision });
  const { kind: referenceKind, ...payload } = item.payload;
  return { ...payload, kind: item.kind, id: item.id, revision: item.revision, name: item.name, referenceKind };
}

export function capturedSlot(history, slot, index) {
  const snapshot = history.inputSnapshot;
  const image = slot === 'reference' ? snapshot?.references?.[index ?? 0] : snapshot?.[slot];
  if (!image?.sha256) usage(`History ${history.id} has no captured ${slot}${slot === 'reference' ? `:${index ?? 0}` : ''} input. Check nai asset read.`, 'history_input_missing');
  return image;
}

/** Resolve once per command, even with parallel batch workers. Registration does not open a file. */
export function imageResolver(ctx, call) {
  const base = ctx.options.file && ctx.options.file !== '-' ? path.dirname(path.resolve(ctx.cwd, ctx.options.file)) : ctx.cwd;
  const lookups = new Map(), files = new Map(), paths = new Map();
  const once = (key, read) => {
    const id = JSON.stringify(key);
    if (!lookups.has(id)) lookups.set(id, read());
    return lookups.get(id);
  };
  async function resolve(value, field) {
    if (!object(value)) usage(`${field} needs an image object: {file}, {ref}, {history} or {kind, …}.`);
    if (value.kind !== undefined) return { image: value };
    const method = ['file', 'ref', 'history'].find(key => Object.hasOwn(value, key));
    const allowed = { file: ['file'], ref: ['ref', 'group', 'revision'], history: ['history', 'revision'] }[method];
    if (!allowed) usage(`${field} needs one of file, ref, history or kind.`);
    for (const key of Object.keys(value)) if (!allowed.includes(key)) usage(`${field}.${key} is not an image field. Put reference settings on references[] only.`);
    if (method === 'file') {
      const absolute = imagePath(value.file, base);
      if (!files.has(absolute)) {
        const name = ctx.session.registerLocalFile(absolute);
        files.set(absolute, name);
        paths.set(name, absolute);
      }
      return { image: { kind: 'inbox', file: files.get(absolute), name: path.basename(absolute) } };
    }
    const { revision } = value;
    if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) usage(`${field}.revision must be a positive integer.`);
    if (method === 'history') {
      const id = value.history;
      const history = await once(['history', id, revision], () => call({ action: 'read', kind: 'history', id, ...(revision !== undefined && { revision }) }));
      if (!history.assetId) usage(`History ${id} has no registered original.`, 'history_original_missing');
      return { image: { kind: 'history', historyId: history.id, historyRevision: history.revision, assetId: history.assetId } };
    }
    const preset = await once(['ref', value.ref, value.group, revision], () => lookupReference(call, value.ref, value.group, { revision }));
    return { image: { kind: 'reference_preset', referenceId: preset.id, referenceRevision: preset.revision }, preset };
  }

  async function reference(raw, index, model) {
    const field = `references[${index}]`;
    if (!object(raw)) usage(`${field} needs an image object.`);
    const { image: nested, ...flat } = raw;
    const written = {};
    for (const key of options) if (Object.hasOwn(flat, key)) { written[key] = flat[key]; delete flat[key]; }
    if (nested !== undefined && Object.keys(flat).length) usage(`${field} has both image and ${Object.keys(flat).join(', ')}.`);
    const { image, preset } = await resolve(nested === undefined ? flat : nested, field);
    if (preset?.referenceKind === 'vibe' && !written.type) usage(`${field}: Vibe Transfer is not supported in the queue. Choose a precise type explicitly to reuse just the image.`, 'vibe_not_supported');
    const saved = preset?.referenceKind === 'precise' ? preset : undefined;
    const [type, sameOutfit] = referenceKindOf(saved?.preciseType ?? 'character');
    const capability = referenceCapability(model);
    const result = { image, type, strength: saved?.strength ?? 1,
      ...(saved && capability?.fidelity && { fidelity: saved.fidelity }),
      ...(saved && capability?.outfit && sameOutfit !== null && (written.type === undefined || written.type === type) && { sameOutfit }),
      ...written };
    // An outfit-only reference already follows the clothes; the wire type has no separate toggle.
    if (result.type === 'outfit' && result.sameOutfit === true) delete result.sameOutfit;
    return result;
  }

  async function normalize(args, preset) {
    if (args.source !== undefined) args.source = (await resolve(args.source, 'source')).image;
    if (args.references === undefined) return;
    if (!Array.isArray(args.references)) usage('references must be an array.');
    if (args.references.length > MAX_REFERENCES) usage(`A recipe takes at most ${MAX_REFERENCES} precise references.`);
    let model = args.model ?? preset?.payload?.params?.model;
    if (!model && args.stylePresetId && !preset && args.references.some(raw => raw?.ref || raw?.image?.ref)) {
      const style = await once(['style', args.stylePresetId], () => call({ action: 'read', kind: 'style_preset', id: args.stylePresetId }));
      model = style.item.payload.params?.model;
    }
    args.references = await Promise.all(args.references.map((value, index) => reference(value, index, model)));
  }

  // A resolved file must work in another process and directory. No ephemeral handle escapes the command.
  function portable(item) {
    const local = image => image?.kind === 'inbox' && paths.get(image.file);
    if (local(item.source)) item.source = { file: local(item.source) };
    if (item.references) item.references = item.references.map(({ image, ...settings }) => local(image) ? { file: local(image), ...settings } : { image, ...settings });
    return item;
  }
  return { normalize, portable };
}

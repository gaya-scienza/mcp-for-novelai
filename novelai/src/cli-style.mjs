/**
 * `nai style`: style presets of the library by exact id or exact name, through asset_library (`call(args)` runs the
 * tool and returns its value), and the CLI's own default style: the id alone in <cliDir>/default-style.json, written
 * atomically, never in the app's settings. The commands are in src/cli-style-spec.mjs.
 *
 * A selector is an id or a name, matched exactly: an id first, then a name; a name two presets share is refused with
 * their ids. Archived presets are found too (prepare_recipe applies them with a warning).
 */
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { CliUsageError } from './cli-spec.mjs';
import { CliFileError, jsonFileText, readJsonFile, writeOutputFile } from './cli-files.mjs';

export { styleCommands } from './cli-style-spec.mjs';

export const DEFAULT_STYLE_FILE = 'default-style.json';
/** The fields `asset_library create {kind:"style_preset", patch}` takes, in the order an export writes them. */
export const STYLE_PATCH_FIELDS = Object.freeze(['name', 'group', 'prompt', 'characterStylePrompt', 'textStylePrompt', 'artists', 'modules', 'negativePrompt', 'textNegativePrompt', 'params', 'notes']);
/** Text fields an export always writes (empty when the preset has none), so a file shows where they go. */
const ALWAYS_EXPORTED = new Set(['characterStylePrompt', 'textStylePrompt']);
const PAGE = 20, MAX_PAGES = 500;

/** A failure of a style command or selection: `error` is the {code, message, details?} envelope of a tool error. */
export class StyleError extends Error {
  constructor(code, message, details) { super(message); this.name = 'StyleError'; this.code = code; this.error = { code, message, ...(details ? { details } : {}) }; }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const defined = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const quoted = value => JSON.stringify(value);
const defaultFile = ctx => path.join(ctx.cliDir, DEFAULT_STYLE_FILE);

/** Every style preset row (id, name, revision, …), all pages. */
async function listStyles(call, { query, includeArchived = true } = {}) {
  const items = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const value = await call(defined({ action: 'list', kinds: ['style_preset'], query, includeArchived, offset: offset || undefined, limit: PAGE }));
    if (!record(value) || !Array.isArray(value.items)) throw new StyleError('invalid_response', 'The library did not return a list of style presets.');
    items.push(...value.items.filter(item => record(item) && item.kind === 'style_preset' && typeof item.id === 'string'));
    if (!value.hasMore || !Number.isSafeInteger(value.nextOffset) || value.nextOffset <= offset) break;
    offset = value.nextOffset;
  }
  return items;
}

/** The row a selector names: an exact id, else the one preset with exactly that name. */
function matchRow(rows, selector) {
  const byId = rows.find(row => row.id === selector);
  if (byId) return byId;
  const named = rows.filter(row => row.name === selector);
  if (named.length === 1) return named[0];
  if (named.length > 1) throw new StyleError('style_ambiguous', `${named.length} style presets are named ${quoted(selector)}: name one by its id (${named.map(row => row.id).join(', ')}).`, { selector, ids: named.map(row => row.id) });
  throw new StyleError('style_not_found', `No style preset has the id or the exact name ${quoted(selector)}; nai style list shows them.`, { selector });
}

/** The whole style preset item ({id, name, revision, archived?, payload, …}) by its id. */
async function readStyle(call, id) {
  const value = await call({ action: 'read', kind: 'style_preset', id });
  const item = value?.item;
  if (!record(item) || item.kind !== 'style_preset' || item.id !== id || !Number.isSafeInteger(item.revision) || !record(item.payload))
    throw new StyleError('invalid_response', `The library did not return the style preset ${quoted(id)} as a complete record.`);
  return { value, item };
}

/** The default preset by its saved id, read directly (never matched as a name); a deleted one is default_style_unavailable. */
async function readDefaultStyle(call, id) {
  try { return await readStyle(call, id); }
  catch (error) {
    if (error?.error?.code !== 'library_not_found') throw error;
    throw new StyleError('default_style_unavailable', `The default style preset ${quoted(id)} is no longer in the library (deleted?). Set another with nai style default set <style>, or nai style default clear.`, { id, file: DEFAULT_STYLE_FILE });
  }
}

/** The default style's id from <cliDir>/default-style.json; null when none is set. */
export async function readDefaultStyleId(ctx) {
  let data;
  try { data = JSON.parse(await readFile(defaultFile(ctx), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new StyleError('default_style_invalid', `Cannot read ${DEFAULT_STYLE_FILE} (${error.code ?? 'invalid JSON'}). Use nai style default set <style> or nai style default clear.`);
  }
  if (typeof data?.id !== 'string' || !data.id) throw new StyleError('default_style_invalid', `${DEFAULT_STYLE_FILE} holds no style id. Use nai style default set <style> or nai style default clear.`);
  return data.id;
}

/**
 * The style preset a command uses: the one `selector` names, or with no selector the CLI default (read by its saved id);
 * null when there is neither. A selector that names nothing, an ambiguous name and a default that is gone are refused
 * (StyleError); any other failure of the read is passed on as it is.
 */
export async function resolveStyle(ctx, call, selector) {
  if (selector !== undefined && (typeof selector !== 'string' || !selector)) throw new CliUsageError('A style is named by its id or its exact name, not an empty value.');
  if (selector === undefined) {
    const id = await readDefaultStyleId(ctx);
    return id === null ? null : (await readDefaultStyle(call, id)).item;
  }
  return (await readStyle(call, matchRow(await listStyles(call), selector).id)).item;
}

/** The preset as a patch file for create / update: the authored fields only (no id, dates or sample images). */
export function stylePatch(item) {
  const payload = item.payload ?? {};
  const patch = {};
  for (const field of STYLE_PATCH_FIELDS) {
    const value = field === 'name' ? (payload.name || item.name) : payload[field];
    if (value !== undefined && value !== null) patch[field] = value;
    else if (ALWAYS_EXPORTED.has(field)) patch[field] = '';
  }
  return patch;
}

async function readPatch(ctx) {
  const patch = await readJsonFile(ctx.options.file, { label: 'The style patch file', cwd: ctx.cwd });
  if (!record(patch)) throw new CliFileError('invalid_json', 'The style patch file must hold one JSON object of preset fields. Nothing was sent.');
  return patch;
}

const identity = item => defined({ id: item.id, name: item.name, revision: item.revision, ...(item.archived ? { archived: true } : {}) });

const HANDLERS = {
  async 'style list'(ctx, call) {
    const rows = await listStyles(call, { query: ctx.options.query, includeArchived: ctx.options.archived === true });
    const defaultId = await readDefaultStyleId(ctx);
    const items = rows.map(({ kind: _kind, ...row }) => ({ ...row, ...(row.id === defaultId ? { isDefault: true } : {}) }));
    return { items, total: items.length, default: defaultId };
  },
  async 'style show'(ctx, call) {
    const row = matchRow(await listStyles(call), ctx.positionals.style);
    const { value } = await readStyle(call, row.id);
    const defaultId = await readDefaultStyleId(ctx);
    return { ...value, isDefault: defaultId === row.id };
  },
  async 'style create'(ctx, call) {
    const patch = await readPatch(ctx);
    return call({ action: 'create', kind: 'style_preset', patch });
  },
  async 'style update'(ctx, call) {
    const patch = await readPatch(ctx);
    const item = await resolveStyle(ctx, call, ctx.positionals.style);
    const expectedRevision = ctx.options['expected-revision'] ?? item.revision;
    return call({ action: 'mutate', command: 'update', items: [{ kind: 'style_preset', id: item.id, expectedRevision }], patch });
  },
  async 'style export'(ctx, call) {
    const item = await resolveStyle(ctx, call, ctx.positionals.style);
    const file = await writeOutputFile(path.resolve(ctx.cwd, ctx.options.output), jsonFileText(stylePatch(item)), { display: ctx.options.output });
    return { file, style: identity(item) };
  },
  async 'style default'(ctx, call) {
    const id = await readDefaultStyleId(ctx);
    if (id === null) return { default: null };
    try { return { default: identity((await readDefaultStyle(call, id)).item) }; }
    catch (error) {
      if (error instanceof StyleError && error.code === 'default_style_unavailable') return { default: { id, unavailable: true }, message: error.message };
      throw error;
    }
  },
  async 'style default set'(ctx, call) {
    const item = await resolveStyle(ctx, call, ctx.positionals.style);
    await writeOutputFile(defaultFile(ctx), jsonFileText({ id: item.id }), { mode: 0o600 });
    return { default: identity(item) };
  },
  async 'style default clear'(ctx) {
    const previous = await readDefaultStyleId(ctx).catch(() => undefined);
    try { await rm(defaultFile(ctx), { force: true }); }
    catch (error) { throw new CliFileError('output_unavailable', `Cannot clear the default style (${error.code}).`, 'output'); }
    return { default: null, cleared: previous !== null };
  },
};

/** Runs one `nai style` command (ctx.key is its path, e.g. "style default set"); returns the output value. */
export async function runStyle(ctx, call) {
  const handler = HANDLERS[ctx.key];
  if (!handler) throw new CliUsageError(`nai ${ctx.key} cannot run here.`);
  return handler(ctx, call);
}

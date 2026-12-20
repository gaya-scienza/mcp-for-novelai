/**
 * Batch preparation of `nai`: a plan of named recipes, each prepared once through the caller's prepare_recipe
 * callback. The plan is checked before the first call; no file or session is touched here.
 */
import { CliUsageError } from './cli-spec.mjs';
import { MAX_QUEUE_ITEMS } from './queue-control.mjs';
import { preparedReceipt } from './cli-recipe.mjs';
import { mergeStyleMods } from './style-preset.mjs';

const usage = message => { throw new CliUsageError(message); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A batch saves new ordinary recipes; an item may ask for several images of its recipe with count, never fixed seeds. */
const FORBIDDEN = ['preview', 'recipeId', 'expectedRevision', 'canvas', 'seeds'];
const SINGLE = new Set(['upscale', 'director']);
const NAME_BYTES = 120;
const nameKey = name => name.normalize('NFKC').toLowerCase();
// Path and reserved characters of Windows/macOS/Linux file names, and controls.
const UNSAFE = /[<>:"/\\|?*\u0000-\u001f\u007f]/;
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/**
 * Batch names as cross-platform file stems (any script): at most 120 UTF-8 bytes, no path or reserved characters, no
 * leading dot or space, no trailing dot or space, no Windows device name. Names equal ignoring case and Unicode
 * normalization are duplicates. Returns them in NFC; throws CliUsageError.
 */
export function validateNames(names) {
  const seen = new Map();
  return names.map((name, index) => {
    if (typeof name !== 'string' || !name) usage(`Item ${index} needs a name.`);
    const stem = name.normalize('NFC'), shown = JSON.stringify(name);
    if (!stem.isWellFormed() || UNSAFE.test(stem) || /^[.\s]|[.\s]$/u.test(stem) || DEVICE.test(stem.split('.')[0].trimEnd()) || Buffer.byteLength(stem) > NAME_BYTES)
      usage(`Item ${index} name ${shown} is not a safe file name (≤120 bytes, no < > : " / \\ | ? * or controls, no leading/trailing dot or space, no Windows device name).`);
    const key = nameKey(stem);
    if (seen.has(key)) usage(`Item ${index} name ${shown} repeats item ${seen.get(key)} (case and Unicode normalization ignored).`);
    seen.set(key, index);
    return stem;
  });
}

/**
 * The names of a plan's items: an item without a name is numbered by its position (01, 02, …; as many digits as the
 * longest number, at least two), stepping past any number a written name already holds. Written names stay as given.
 */
function itemNames(items) {
  const given = items.map(item => item.name);
  const taken = given.filter(name => typeof name === 'string').map(nameKey);
  for (let width = Math.max(2, String(items.length).length); ; width++) {
    const used = new Set(taken);
    const names = given.map((name, index) => {
      if (name !== undefined) return name;
      let number = index + 1, stem;
      while (used.has(stem = String(number).padStart(width, '0'))) number++;
      used.add(stem);
      return stem;
    });
    if (names.every((name, index) => given[index] !== undefined || name.length === width)) return names;
  }
}

/**
 * Two layers of style module switches ({id: boolean}) merged per id, `override` winning; undefined when neither holds
 * one. A layer that is not such an object is refused here, never dropped.
 */
export function mergedStyleMods(base, override, label) {
  for (const mods of [base, override]) if (mods !== undefined && (!record(mods) || !Object.values(mods).every(value => typeof value === 'boolean')))
    usage(`${label}: mods must be an object of style module ids, each true (on) or false (off).`);
  return mergeStyleMods(base, override);
}

function checkCount(count, label) {
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > MAX_QUEUE_ITEMS))
    usage(`${label} must be an integer 1–${MAX_QUEUE_ITEMS}.`);
}

function checkTotal(counts) {
  const total = counts.reduce((sum, value) => sum + (value ?? 1), 0);
  if (total > MAX_QUEUE_ITEMS) usage(`The batch asks for ${total} images; one enqueue takes at most ${MAX_QUEUE_ITEMS}.`);
}

/**
 * Validate a plan before any preparation; unnamed items are numbered (itemNames). Also used by resolve and generate.
 * An item's count (else defaults.count, else none) is taken out of its recipe; `count` overrides every item's.
 * Returns {mode, names, recipes, counts} with counts[i] undefined where none was given.
 */
export function batchItems(plan, { count } = {}) {
  if (!record(plan) || Object.keys(plan).some(key => key !== 'defaults' && key !== 'items')) usage('Expected a batch plan with only defaults and items.');
  const { defaults = {}, items } = plan;
  if (!record(defaults) || Object.hasOwn(defaults, 'name')) usage('defaults must be an object of recipe fields, without name.');
  if (!Array.isArray(items) || !items.length || items.length > MAX_QUEUE_ITEMS || !items.every(record)) usage(`items must list 1–${MAX_QUEUE_ITEMS} objects {name?, …recipe fields}.`);
  checkCount(count, '--count');
  const names = validateNames(itemNames(items));
  const counts = [];
  const recipes = items.map(({ name: _, ...fields }, index) => {
    const shown = `Item ${index} (${JSON.stringify(names[index])})`;
    const { count: own, mods: _mods, ...args } = { ...defaults, ...fields };
    // Module switches merge per id: an item turns one module off without dropping the defaults' other switches.
    const mods = mergedStyleMods(defaults.mods, fields.mods, shown);
    if (mods) args.mods = mods;
    const forbidden = FORBIDDEN.filter(key => Object.hasOwn(args, key));
    if (forbidden.length) usage(`${shown} has ${forbidden.join(', ')}: a batch saves new recipes; ask for several images with count.`);
    checkCount(own, `${shown} count`);
    counts.push(count ?? own);
    return args;
  });
  const mode = recipes[0].mode, other = recipes.findIndex(args => args.mode !== mode);
  if (mode === undefined || other >= 0) usage(`A batch needs one mode for every item${other >= 0 ? `; item ${other} differs from item 0` : ''}.`);
  const several = counts.findIndex(value => value > 1);
  if (SINGLE.has(mode) && several >= 0) usage(`Item ${several} (${JSON.stringify(names[several])}): ${mode} makes one image per recipe; count must be 1.`);
  checkTotal(counts);
  return { mode, names, recipes, counts };
}

/** Queue-order file stems. The 120-byte input limit leaves room for the draw suffix without cutting the name. */
export function batchNames(items) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_QUEUE_ITEMS || !items.every(record)) usage('Expected a named receipt from nai batch prepare.');
  const written = validateNames(items.map(item => item.name));
  const counts = items.map(({ count }, i) => {
    checkCount(count, `Item ${i} count`);
    return count ?? 1;
  });
  checkTotal(counts);
  const taken = new Set(written.map(nameKey));
  return written.flatMap((stem, i) => {
    const count = counts[i];
    if (count === 1) return stem;
    // Distinct stems give distinct prefix-number pairs. Only explicit names can collide with them.
    const width = Math.max(2, String(count).length);
    let n = 0;
    return Array.from({ length: count }, () => {
      let name;
      do { name = `${stem}-${String(++n).padStart(width, '0')}`; } while (taken.has(nameKey(name)));
      return name;
    });
  });
}

/**
 * Prepares every item of {defaults?, items:[{name?, …recipe fields}]} (defaults merged shallowly; mods per module id) with
 * `prepare(args)` → the prepare_recipe value, at most `jobs` (1–8) at a time. On the first failure no item starts,
 * running ones are awaited, and that error is thrown: a ToolFailure keeps its class and code and gains
 * error.batchItem {index, name} and the item in its message.
 *
 * Each item is prepared once, without its count; the count comes back on its receipt item.
 * Returns, in input order, {ready:true, mode, items:[{name, …preparedReceipt, count?}], warnings:[{name, …}]}, or when any
 * item is not ready {ready:false, mode, blocked:[{name, recipeId, recipeRevision, readiness, next?}], warnings}.
 */
export async function prepareBatch(plan, prepare, jobs = 4) {
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 8) usage('jobs must be an integer 1–8.');
  const { mode, names, recipes, counts } = batchItems(plan);
  const results = [];
  let next = 0, failure;
  const worker = async () => {
    while (!failure && next < recipes.length) {
      const index = next++;
      try { results[index] = await prepare(recipes[index]); }
      catch (error) {
        if (!failure && record(error?.error)) {
          error.batchItem = error.error.batchItem = { index, name: names[index] };
          error.message = error.error.message = `Batch item ${index} (${JSON.stringify(names[index])}): ${error.error.message}`;
        }
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, recipes.length) }, worker));
  if (failure) throw failure;

  const warnings = results.flatMap((value, index) => (value.warnings ?? []).map(warning => ({ name: names[index], ...warning })));
  const blocked = results.flatMap((value, index) => value.ready ? [] : [{ name: names[index], recipeId: value.recipeId, recipeRevision: value.recipeRevision, readiness: value.readiness, ...(value.next !== undefined ? { next: value.next } : {}) }]);
  if (blocked.length) return { ready: false, mode, blocked, warnings };
  return { ready: true, mode, items: results.map((value, index) => ({ name: names[index], ...preparedReceipt(value, recipes[index]), ...(counts[index] !== undefined && { count: counts[index] }) })), warnings };
}

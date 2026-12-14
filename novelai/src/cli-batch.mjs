/**
 * Batch preparation of `nai`: a plan of named recipes, each prepared once through the caller's prepare_recipe
 * callback. The plan is checked before the first call; no file or session is touched here.
 */
import { CliUsageError } from './cli-spec.mjs';
import { MAX_QUEUE_ITEMS } from './queue-control.mjs';
import { preparedReceipt } from './cli-recipe.mjs';

const usage = message => { throw new CliUsageError(message); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A batch saves new ordinary recipes of one image each. */
const FORBIDDEN = ['preview', 'recipeId', 'expectedRevision', 'canvas', 'count', 'seeds'];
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
    if (!stem.isWellFormed() || UNSAFE.test(stem) || /^[.\s]|[.\s]$/u.test(stem) || DEVICE.test(stem.split('.')[0].trimEnd()) || Buffer.byteLength(stem) > 120)
      usage(`Item ${index} name ${shown} is not a safe file name (≤120 bytes, no < > : " / \\ | ? * or controls, no leading/trailing dot or space, no Windows device name).`);
    const key = stem.normalize('NFKC').toLowerCase();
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
  const taken = given.filter(name => typeof name === 'string').map(name => name.normalize('NFKC').toLowerCase());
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

/** Validate a plan before any preparation; unnamed items are numbered (itemNames). Also used by resolve and generate. */
export function batchItems(plan) {
  if (!record(plan) || Object.keys(plan).some(key => key !== 'defaults' && key !== 'items')) usage('Expected a batch plan with only defaults and items.');
  const { defaults = {}, items } = plan;
  if (!record(defaults) || Object.hasOwn(defaults, 'name')) usage('defaults must be an object of recipe fields, without name.');
  if (!Array.isArray(items) || !items.length || items.length > MAX_QUEUE_ITEMS || !items.every(record)) usage(`items must list 1–${MAX_QUEUE_ITEMS} objects {name?, …recipe fields}.`);
  const names = validateNames(itemNames(items));
  const recipes = items.map(({ name: _, ...fields }, index) => {
    const args = { ...defaults, ...fields };
    const forbidden = FORBIDDEN.filter(key => Object.hasOwn(args, key));
    if (forbidden.length) usage(`Item ${index} (${JSON.stringify(names[index])}) has ${forbidden.join(', ')}: a batch saves new recipes of one image each.`);
    return args;
  });
  const mode = recipes[0].mode, other = recipes.findIndex(args => args.mode !== mode);
  if (mode === undefined || other >= 0) usage(`A batch needs one mode for every item${other >= 0 ? `; item ${other} differs from item 0` : ''}.`);

  return { mode, names, recipes };
}

/**
 * Prepares every item of {defaults?, items:[{name?, …recipe fields}]} (defaults merged shallowly) with
 * `prepare(args)` → the prepare_recipe value, at most `jobs` (1–8) at a time. On the first failure no item starts,
 * running ones are awaited, and that error is thrown: a ToolFailure keeps its class and code and gains
 * error.batchItem {index, name} and the item in its message.
 *
 * Returns, in input order, {ready:true, mode, items:[{name, …preparedReceipt}], warnings:[{name, …}]}, or when any
 * item is not ready {ready:false, mode, blocked:[{name, recipeId, recipeRevision, readiness, next?}], warnings}.
 */
export async function prepareBatch(plan, prepare, jobs = 4) {
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 8) usage('jobs must be an integer 1–8.');
  const { mode, names, recipes } = batchItems(plan);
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
  return { ready: true, mode, items: results.map((value, index) => ({ name: names[index], ...preparedReceipt(value, recipes[index]) })), warnings };
}

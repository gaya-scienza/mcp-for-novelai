/** High-level drafts are CLI sugar. Expansion reads each style once per plan; the result is a plain batch plan. */
import { CliUsageError } from './cli-spec.mjs';
import { batchItems, mergedStyleMods } from './cli-batch.mjs';
import { imageFlag } from './cli-image-inputs.mjs';
import { readJsonFile } from './cli-files.mjs';
import { MEDIUM_FILLED, MODE_FIELDS, resolveRecipe } from './recipe-queue.mjs';
import { BridgeError } from './bridge-client.mjs';
import { parseStyleModsFlag } from './style-preset.mjs';

const usage = message => { throw new CliUsageError(message); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Parse flags without consulting the library or opening an input image. */
function imageOverrides({ options: o, cwd }) {
  const overrides = {};
  if (o.mode !== undefined) overrides.mode = o.mode;
  if (o.source !== undefined) overrides.source = imageFlag(o.source, cwd);
  if (o.ref !== undefined) overrides.references = o.ref.map(raw => imageFlag(raw, cwd));
  if (o.strength !== undefined) {
    if (o.strength < 0 || o.strength > 1) usage('--strength takes a number from 0 to 1.');
    overrides.strength = o.strength;
  }
  return overrides;
}

export function withImageOverrides(recipe, overrides) {
  const { mods: _mods, ...args } = { ...recipe, ...overrides };
  // --mods lays its switches over the recipe's per module id; no mods key when neither has one.
  const mods = mergedStyleMods(recipe.mods, overrides.mods, 'The recipe');
  if (mods) args.mods = mods;
  if (recipe.references !== undefined && overrides.references !== undefined) {
    if (!Array.isArray(recipe.references)) usage('references must be an array.');
    args.references = [...recipe.references, ...overrides.references];
  }
  if (args.source && !args.mode) args.mode = 'i2i';
  if (args.mode === 'i2i' && args.source && args.strength === undefined) args.strength = 0.7;
  return args;
}

/** Keep the requested input separate from resolution: a retry must not consult a changed default or preset. */
export async function readDraft(ctx) {
  const o = ctx.options;
  if ((o.file === undefined) === (o.scene === undefined)) usage('Give -f <plan.json> or --scene <prompt>.');
  if (o.character !== undefined && o.file !== undefined) usage('--character goes with --scene.');
  if (o.style !== undefined && o['no-style']) usage('Choose either --style or --no-style.');
  const input = o.file !== undefined ? await readJsonFile(o.file, { cwd: ctx.cwd, label: 'The draft' })
    : { scene: o.scene, ...(o.character !== undefined && { character: o.character }) };
  const overrides = imageOverrides(ctx);
  for (const field of ['width', 'height', 'seed', 'model', 'steps']) if (o[field] !== undefined) overrides[field] = o[field];
  if (o['allow-text']) overrides.allowText = true;
  if (o['negative-remove']) overrides.negativeRemove = o['negative-remove'];
  if (o.mods !== undefined) {
    let mods;
    try { mods = parseStyleModsFlag(o.mods); }
    catch (error) { usage(error.message); }
    if (mods) overrides.mods = mods;
  }
  return { input, overrides, ...(o.count !== undefined && { count: o.count }), ...(o.style !== undefined && { style: o.style }), ...(o['no-style'] && { noStyle: true }) };
}

function namedPlan(input) {
  if (Array.isArray(input)) return { items: input };
  if (!record(input)) usage('Expected an image draft or a batch.');
  if (!Object.hasOwn(input, 'items')) return { items: [{ name: 'image', ...input }] };
  return input;
}

/**
 * A complete raw recipe (a history recipe, an expanded plan): no scene/character shorthand and every field its mode
 * requires written out, stylePrompt and negativePrompt included. The CLI default style is not laid over it again.
 */
const rawRecipe = (raw, args) => raw.scene === undefined && raw.character === undefined && !textCharacters(raw.characters)
  && args.allowText === undefined && args.applyCharacterStyle === undefined && args.negativeRemove === undefined && args.mods === undefined
  && MODE_FIELDS[args.mode]?.required?.every(key => Object.hasOwn(args, key) || (args.effort === 'medium' && MEDIUM_FILLED.includes(key)));

const textCharacters = characters => Array.isArray(characters) && characters.some(item => typeof item === 'string');
export const hasDraftFields = input => record(input) && (input.scene !== undefined || input.character !== undefined || input.style !== undefined || textCharacters(input.characters));

/** Shorthands may replace whole defaults, never silently discard a field supplied alongside them. */
function shorthand({ scene, character, ...fields }) {
  if (scene !== undefined) {
    if (fields.positivePrompt !== undefined) usage('Use scene or positivePrompt, not both.');
    fields.positivePrompt = scene;
  }
  if (character !== undefined) {
    if (fields.characters !== undefined) usage('Use character or characters, not both.');
    fields.characters = [{ prompt: character, useCoords: false }];
  } else if (textCharacters(fields.characters)) {
    // A plain description is a character without a position; written objects stay as they are.
    fields.characters = fields.characters.map(item => typeof item === 'string' ? { prompt: item, useCoords: false } : item);
  }
  return fields;
}

/** Expands to {items:[{name, count?, …recipe}], styles, warnings}; `count` (--count) replaces every item's count. */
export async function expandDraft({ input, overrides = {}, style, noStyle, count }, lookup, images) {
  const plan = namedPlan(input);
  if (plan.defaults !== undefined && !record(plan.defaults)) usage('defaults must be an object.');
  const defaults = { mode: overrides.source || plan.defaults?.source ? 'i2i' : 't2i', ...plan.defaults };
  // Decide the mode per item before the batch's single-mode check. A flag overrides every item.
  const inputs = Array.isArray(plan.items) ? plan.items.map(item => {
    if (!record(item)) return item;
    const mode = overrides.mode ?? item.mode ?? plan.defaults?.mode ?? (item.source ? 'i2i' : defaults.mode);
    return { ...item, mode };
  }) : plan.items;
  const { mode, recipes, names, counts } = batchItems({ ...plan, defaults, items: inputs }, { count });
  const postprocess = mode === 'upscale' || mode === 'director';
  const cache = new Map(), styles = new Map(), items = [], warnings = [];
  for (const [index, raw] of recipes.entries()) {
    const name = names[index];
    const { style: localStyle, stylePresetId, ...recipe } = shorthand(raw);
    const args = withImageOverrides({ ...(!postprocess && { seed: null }), ...recipe }, overrides);
    const selectors = [style, localStyle, stylePresetId].filter(value => value !== undefined);
    if (selectors.length > 1 || (selectors.length && noStyle)) usage(`${name}: use just one style selector.`);
    const selector = selectors[0];
    if (selector !== undefined && (typeof selector !== 'string' || !selector.trim() || postprocess)) usage(`${name}: invalid style for ${mode}.`);
    // The CLI default goes under every draft, its own stylePrompt (even '') added after the preset's; a named style always applies.
    let preset;
    if (selector !== undefined || (!noStyle && !postprocess && !rawRecipe(raw, args))) {
      if (!cache.has(selector)) cache.set(selector, await lookup(selector));
      preset = cache.get(selector);
    }
    if (stylePresetId !== undefined && preset?.id !== stylePresetId) usage(`${name}: stylePresetId must be an exact id, not a name.`);
    if (preset) {
      for (const field of ['stylePrompt', 'negativePrompt']) if (args[field] !== undefined && typeof args[field] !== 'string') usage(`${name}: ${field} must be text.`);
      args.stylePresetId = preset.id;
      styles.set(preset.id, { id: preset.id, revision: preset.revision, name: preset.name });
    } else if (!postprocess) {
      // With explicit sampling settings a draft without a preset only needs the scene.
      if (args.stylePrompt === undefined) args.stylePrompt = '';
      if (args.negativePrompt === undefined) args.negativePrompt = '';
    }
    await images?.normalize(args, preset);
    try {
      // Use the same per-mode checks and preset semantics as prepare_recipe, without writing any host recipes here.
      const { plan, args: expanded } = resolveRecipe(args, { stylePreset: preset });
      for (const warning of plan.warnings) warnings.push({ name, ...warning });
      items.push({ name, ...(counts[index] !== undefined && { count: counts[index] }), ...expanded });
    } catch (error) {
      if (!(error instanceof BridgeError)) throw error;
      const hint = !preset && !noStyle && error.details?.fields?.includes('model') ? ' Select a style with --style <name> or nai style default set <name>.' : '';
      throw new CliUsageError(`${name}: ${error.message}${hint}`, error.code);
    }
  }
  return { items, styles: [...styles.values()], warnings };
}

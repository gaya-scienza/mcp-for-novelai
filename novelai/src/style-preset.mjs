/**
 * A style preset as prepare_recipe uses it (issue #1): prepare_recipe {stylePresetId} reads the preset from the
 * library once and writes its style, its negative text and its recommended sampling settings into the call, so the
 * recipe that is frozen holds plain text and values and no link to the preset (a later edit of the preset changes no
 * recipe; a revision passes stylePresetId again and takes the preset as it is then).
 *
 * - Style: the enabled artists, then the preset's prompt, then the call's own stylePrompt, joined with ", ".
 *   An artist of weight 1 is written as its name, any other weight as weight::name:: (negative weights too).
 * - Negative: the preset's negativePrompt, then its textNegativePrompt (the text that keeps writing out of the image;
 *   left out with allowText:true, and only then: the prompts are never searched for speech bubbles), then the call's
 *   own negativePrompt.
 * - Text suppression: textStylePrompt (positive) goes after the preset's prompt, before the call's stylePrompt; with
 *   allowText:true it is left out together with textNegativePrompt.
 * - Character style: characterStylePrompt goes before the first character's prompt (not when that prompt already holds
 *   it whole at comma boundaries, nor with applyCharacterStyle:false); no character is created.
 * - negativeRemove: exact top-level tags taken out of the preset's negative texts; the call's own negativePrompt stays.
 * - Sampling settings: a setting the preset recommends is used where the call has none; the call's own value wins.
 *
 * Pure functions; the one host read is readStylePreset (asset_library read, the method recipe sources already use).
 */
import { BridgeError } from './bridge-client.mjs';

/** The sampling settings a style preset may recommend (contracts StylePresetParamsSchema). */
export const STYLE_PRESET_PARAM_FIELDS = Object.freeze(['model', 'steps', 'cfgScale', 'cfgRescale', 'sampler', 'noiseSchedule', 'ucPreset', 'qualityPreset']);
/** The fields a call may leave out when it names a style preset: the two texts always, a setting when the preset has it. */
export const STYLE_PRESET_TEXT_FIELDS = Object.freeze(['stylePrompt', 'negativePrompt']);
const NOTES_MAX = 600;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A part of a prompt without the blanks and commas around it ('' when nothing is left). */
const part = value => typeof value === 'string' ? value.replace(/^[\s,]+|[\s,]+$/g, '') : '';
/** Prompt parts joined with ", ", empty ones left out. */
export const joinPromptParts = (...parts) => parts.map(part).filter(Boolean).join(', ');

/** The artists of a preset that can be written: a name and a finite weight. */
const artistsOf = payload => (Array.isArray(payload?.artists) ? payload.artists : []).filter(artist => record(artist) && typeof artist.name === 'string' && part(artist.name) && Number.isFinite(artist.weight));
/** One artist as prompt text: the name at weight 1, else weight::name:: (the weight with at most four decimals). */
export function artistPromptText(artist) {
  const name = part(artist.name), weight = Number(artist.weight.toFixed(4));
  return weight === 1 ? name : `${weight}::${name}::`;
}
/** The style text of a preset: its enabled artists, then its prompt. */
export const stylePresetStyleText = payload => joinPromptParts(...artistsOf(payload).filter(artist => artist.enabled === true).map(artistPromptText), payload?.prompt);

/**
 * A prompt split at its top-level commas, each part as written (blanks included, so joining the parts with "," gives
 * the text back). A comma inside braces, brackets, parentheses or a weighted group (weight::…::) does not split.
 */
export function topLevelPromptParts(text) {
  const parts = [];
  let start = 0, depth = 0, group = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ':' && text[i + 1] === ':') {
      // A number right before "::" opens a weighted group; the next "::" closes it.
      if (group) group = false;
      else if (/(?:^|[\s,{[(])-?(?:\d+\.?\d*|\.\d+)$/.test(text.slice(start, i))) group = true;
      i++;
      continue;
    }
    if (group) continue;
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}
const tagsOf = text => topLevelPromptParts(text).map(piece => piece.trim()).filter(Boolean);
/** Whether `text` holds every top-level tag of `run`, in its order and next to each other (compared at comma boundaries). */
export function containsPromptRun(text, run) {
  const hay = tagsOf(text), needle = tagsOf(run);
  if (!needle.length) return true;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((tag, j) => hay[i + j] === tag)) return true;
  return false;
}
/** `text` without the top-level tags in `remove` (exact, after trimming); every other part stays as written. */
function withoutTags(text, remove, removed) {
  if (typeof text !== 'string' || !remove.size) return text;
  return topLevelPromptParts(text).filter(piece => {
    const tag = piece.trim();
    if (!remove.has(tag)) return true;
    removed.add(tag);
    return false;
  }).join(',');
}

/**
 * The call with the preset written into it. Returns {args, applied}: `args` are prepare_recipe arguments without
 * stylePresetId, allowText, applyCharacterStyle and negativeRemove (what recipePlan validates and freezes), `applied`
 * is the readback's stylePreset entry: the texts as frozen, which parts took effect, the names of the settings taken
 * from the preset (params) and of the settings the preset recommends that the call wrote itself (overridden).
 *
 * - textStylePrompt (the positive part that keeps writing out of the image) goes after the preset's prompt and before
 *   the call's stylePrompt; allowText:true leaves it out with textNegativePrompt.
 * - characterStylePrompt is put before the first character's prompt, unless that prompt already holds it whole (at
 *   comma boundaries) or applyCharacterStyle is false; no character is ever created.
 * - negativeRemove takes exact top-level tags out of the preset's negative texts (never the call's own negativePrompt,
 *   never a tag inside a weighted group or braces).
 */
export function applyStylePreset(args, item) {
  const payload = item.payload, allowText = args.allowText === true;
  const artists = artistsOf(payload), enabled = artists.filter(artist => artist.enabled === true);
  const textStyle = part(payload.textStylePrompt);
  const stylePrompt = joinPromptParts(...enabled.map(artistPromptText), payload.prompt, allowText ? '' : textStyle, args.stylePrompt);
  const remove = new Set((Array.isArray(args.negativeRemove) ? args.negativeRemove : []).map(tag => typeof tag === 'string' ? tag.trim() : '').filter(Boolean)), removed = new Set();
  const presetStyleNegative = part(payload.negativePrompt), presetTextNegative = part(payload.textNegativePrompt);
  const styleNegative = part(withoutTags(presetStyleNegative, remove, removed));
  const textNegative = allowText ? presetTextNegative : part(withoutTags(presetTextNegative, remove, removed));
  const own = part(args.negativePrompt);
  const negativePrompt = joinPromptParts(styleNegative, allowText ? '' : textNegative, own);
  const state = (preset, result) => !preset ? 'none' : result ? 'applied' : 'removed';
  const recommended = record(payload.params) ? payload.params : {}, params = {}, overridden = [];
  for (const field of STYLE_PRESET_PARAM_FIELDS) {
    if (recommended[field] === undefined || recommended[field] === null) continue;
    if (Object.hasOwn(args, field)) overridden.push(field);
    else params[field] = recommended[field];
  }
  // The character style: before the first character's prompt, if there is one that does not hold it yet.
  const characterStyle = tagsOf(part(payload.characterStylePrompt)).join(', '), characters = {};
  let characterStatus = null;
  if (characterStyle) {
    const first = Array.isArray(args.characters) ? args.characters[0] : undefined;
    if (args.applyCharacterStyle === false) characterStatus = 'off';
    else if (!record(first) || typeof first.prompt !== 'string' || !/\S/.test(first.prompt)) characterStatus = 'no_character';
    else if (containsPromptRun(first.prompt, characterStyle)) characterStatus = 'present';
    else {
      characterStatus = 'prefixed';
      characters.characters = [{ ...first, prompt: `${characterStyle}, ${first.prompt.replace(/^[\s,]+/, '')}` }, ...args.characters.slice(1)];
    }
  }
  const { stylePresetId: _id, allowText: _allowText, applyCharacterStyle: _character, negativeRemove: _remove, ...rest } = args;
  const notes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
  const notFound = [...remove].filter(tag => !removed.has(tag));
  return {
    args: { ...rest, ...params, ...characters, stylePrompt, negativePrompt },
    applied: {
      id: item.id, revision: item.revision, name: typeof item.name === 'string' && item.name ? item.name : payload.name,
      ...(item.archived === true ? { archived: true } : {}),
      stylePrompt, negativePrompt,
      ...(artists.length ? { artists: { used: enabled.length, off: artists.length - enabled.length } } : {}),
      ...(textStyle ? { textStyle: allowText ? 'skipped' : 'applied' } : {}),
      ...(part(args.stylePrompt) ? { yourStylePrompt: 'appended' } : {}),
      ...(characterStatus ? { characterStyle: { prompt: characterStyle, status: characterStatus } } : {}),
      negative: {
        style: state(presetStyleNegative, styleNegative),
        text: !presetTextNegative ? 'none' : allowText ? 'skipped' : state(presetTextNegative, textNegative),
        ...(own ? { yours: 'appended' } : {}),
        ...(removed.size ? { removed: [...removed] } : {}),
        ...(notFound.length ? { notFound } : {}),
      },
      ...(Object.keys(params).length ? { params: Object.keys(params) } : {}),
      ...(overridden.length ? { overridden } : {}),
      ...(notes ? { notes: notes.length > NOTES_MAX ? `${notes.slice(0, NOTES_MAX)}…` : notes } : {}),
    },
  };
}

/**
 * The style preset `id` as the library holds it now: {id, revision, name, archived, payload}. Refused, with nothing
 * saved: an id that names no style preset (also one in Recently Deleted) and a reply that is not that preset.
 */
export async function readStylePreset(bridge, id, { signal, method = 'asset_library' } = {}) {
  const at = { field: 'stylePresetId', stylePresetId: id, saved: false };
  let reply;
  try { reply = await bridge.call(method, { action: 'read', kind: 'style_preset', id }, signal); }
  catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    const details = { ...at, ...(record(error.details) ? { hostDetails: error.details } : {}) };
    if (error.code === 'library_not_found') throw new BridgeError(error.code, `stylePresetId ${JSON.stringify(id)} is not a style preset in the library: ${error.message} asset_library list {kinds:["style_preset"]} gives the ids. Nothing was saved.`, { ...details, reason: 'style_preset_not_found' });
    throw new BridgeError(error.code, `The style preset ${JSON.stringify(id)} could not be read (${error.message}). Nothing was saved.`, details);
  }
  const item = reply?.item;
  if (!record(item) || item.kind !== 'style_preset' || item.id !== id || !Number.isSafeInteger(item.revision) || item.revision < 1 || !record(item.payload) || typeof item.payload.prompt !== 'string')
    throw new BridgeError('invalid_response', `The library did not return the style preset ${JSON.stringify(id)} as a complete record. Nothing was saved.`, at);
  return { id: item.id, revision: item.revision, name: item.name, archived: item.archived === true, payload: item.payload };
}

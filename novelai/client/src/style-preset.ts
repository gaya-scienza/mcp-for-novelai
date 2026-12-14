import type { GenerateParams, StylePromptPreset } from './types';

/**
 * How a Style preset becomes prompt text and settings (issue #1), for the window: the canvas applies a preset with
 * these, and the library shows the result. The MCP server has the same rules for prepare_recipe stylePresetId
 * (novelai/src/style-preset.mjs); a test of the server compares the two on the same presets.
 *
 * - Style: the enabled artists, then the preset's prompt, then its textStylePrompt (the positive tags that keep writing
 *   out of the image, e.g. no text), joined with ", "; the textStylePrompt is left out when text is allowed. An artist of
 *   weight 1 is written as its name, any other weight as weight::name:: (negative weights too).
 * - Character: the preset's characterStylePrompt goes before the first character's prompt (characterStylePrefixed).
 * - Negative: the preset's negativePrompt, then its textNegativePrompt (the text that keeps writing out of the image),
 *   which is left out only when text is allowed.
 * - The artists are never written back into `prompt`: it holds the rest of the style.
 */
export type StylePresetArtist = NonNullable<StylePromptPreset['artists']>[number];
export type StylePresetParams = NonNullable<StylePromptPreset['params']>;
/** The sampling settings a Style preset may recommend, in the order they are applied (the model first). */
export const STYLE_PRESET_PARAM_FIELDS = ['model', 'steps', 'cfgScale', 'cfgRescale', 'sampler', 'noiseSchedule', 'ucPreset', 'qualityPreset'] as const satisfies readonly (keyof GenerateParams)[];
export const STYLE_PRESET_ARTIST_LIMIT = 64;

/** A part of a prompt without the blanks and commas around it ('' when nothing is left). */
const part = (value: unknown) => typeof value === 'string' ? value.replace(/^[\s,]+|[\s,]+$/g, '') : '';
/** Prompt parts joined with ", ", empty ones left out. */
export const joinPromptParts = (...parts: unknown[]) => parts.map(part).filter(Boolean).join(', ');

export type StylePresetLike = Pick<StylePromptPreset, 'prompt' | 'artists' | 'negativePrompt' | 'textNegativePrompt' | 'textStylePrompt' | 'characterStylePrompt' | 'params'>;
/** The artists of a preset that can be written: a name and a finite weight. */
const writable = (preset: StylePresetLike) => (Array.isArray(preset.artists) ? preset.artists : []).filter(artist => artist && typeof artist.name === 'string' && part(artist.name) && Number.isFinite(artist.weight));
/** One artist as prompt text: the name at weight 1, else weight::name:: (the weight with at most four decimals). */
export function artistPromptText(artist: Pick<StylePresetArtist, 'name' | 'weight'>) {
  const name = part(artist.name), weight = Number(artist.weight.toFixed(4));
  return weight === 1 ? name : `${weight}::${name}::`;
}
/** The style text of a preset: its enabled artists, then its prompt (the server's stylePresetStyleText). */
export const stylePresetStyleText = (preset: StylePresetLike) => joinPromptParts(...writable(preset).filter(artist => artist.enabled === true).map(artistPromptText), preset.prompt);
/** The Style as applying a preset writes it: its style text, then its text-suppressing tags unless text is allowed. */
export const stylePresetAppliedStyle = (preset: StylePresetLike, allowText = false) => joinPromptParts(stylePresetStyleText(preset), allowText ? '' : preset.textStylePrompt);
/** The negative text of a preset: the style's own, then the text-suppressing part unless text is allowed. */
export const stylePresetNegativeText = (preset: StylePresetLike, allowText = false) => joinPromptParts(preset.negativePrompt, allowText ? '' : preset.textNegativePrompt);
/** The settings a preset recommends, as a patch of generation parameters in the order they are applied. */
export function stylePresetParamsPatch(preset: StylePresetLike): Partial<GenerateParams> {
  const recommended = (preset.params ?? {}) as Record<string, unknown>;
  return Object.fromEntries(STYLE_PRESET_PARAM_FIELDS.filter(key => recommended[key] !== undefined && recommended[key] !== null).map(key => [key, recommended[key]])) as Partial<GenerateParams>;
}
/**
 * What applying a preset to a recipe writes: the Style always; the negative prompt when the preset has negative text
 * that takes effect (a preset without any leaves the recipe's own); the recommended settings only when asked for.
 */
export function stylePresetApplication(preset: StylePresetLike, options: { withParams?: boolean; allowText?: boolean } = {}) {
  const negativePrompt = stylePresetNegativeText(preset, options.allowText === true);
  return { stylePrompt: stylePresetAppliedStyle(preset, options.allowText === true), ...(negativePrompt ? { negativePrompt } : {}), params: options.withParams === true ? stylePresetParamsPatch(preset) : {} };
}
/** What a preset holds beside its style text, for the lists that show it. */
export const stylePresetHas = (preset: StylePresetLike) => ({
  artists: writable(preset).length, negative: Boolean(part(preset.negativePrompt)), textNegative: Boolean(part(preset.textNegativePrompt)), params: Object.keys(stylePresetParamsPatch(preset)).length,
  textStyle: Boolean(part(preset.textStylePrompt)), character: Boolean(part(preset.characterStylePrompt)),
});

/**
 * A prompt split at its top-level commas, each part as written (joining with "," gives the text back). A comma inside
 * braces, brackets, parentheses or a weighted group (weight::…::) does not split: the server's topLevelPromptParts.
 */
function topLevelParts(text: string) {
  const parts: string[] = [];
  let start = 0, depth = 0, group = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ':' && text[i + 1] === ':') {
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
/** The top-level tags of a prompt, trimmed, empty ones left out. */
const commaParts = (text: string) => topLevelParts(text).map(piece => piece.trim()).filter(Boolean);
/** Whether `parts` holds `inner` as consecutive whole parts. */
const holdsParts = (parts: string[], inner: string[]) => inner.length > 0 && parts.some((_, start) => inner.every((piece, offset) => parts[start + offset] === piece));
/** `text` without its first `count` tags and the blanks and commas after them (the rest is kept as written). */
function dropLeadingParts(text: string, count: number) {
  const pieces = topLevelParts(text);
  let index = 0;
  for (let seen = 0; index < pieces.length && seen < count; index++) if (pieces[index].trim()) seen++;
  return pieces.slice(index).join(',').replace(/^[\s,]+/, '');
}
/**
 * The first character's prompt after a preset's characterStylePrompt is put before it. `previous` is the prefix an
 * earlier preset put there (the one whose Style the recipe still has): when the prompt begins with it, it is taken off
 * first, so switching presets does not stack prefixes. A prompt that already holds the whole prefix (as whole comma
 * parts, anywhere) is not prefixed again. The rest of the prompt is kept as it is written. Returns the prompt itself
 * when nothing changes.
 */
export function characterStylePrefixed(prompt: string, prefix: unknown, previous: unknown[] = []) {
  const wanted = commaParts(part(prefix)), own = commaParts(prompt);
  let rest = prompt;
  for (const earlier of previous) {
    const old = commaParts(part(earlier));
    if (!old.length || (old.length === wanted.length && old.every((piece, index) => piece === wanted[index]))) continue;
    if (old.every((piece, index) => own[index] === piece)) { rest = dropLeadingParts(prompt, old.length); break; }
  }
  if (!wanted.length || holdsParts(commaParts(rest), wanted)) return rest;
  const head = wanted.join(', ');
  return rest.trim() ? `${head}, ${rest.replace(/^[\s,]+/, '')}` : head;
}

/**
 * An artist list read out of a style text, for a preset made from an existing Style: every top-level part that is an
 * artist tag ("artist:name", also weighted as 1.2::artist:name:: or with one tag in braces or brackets) becomes an
 * artist; everything else stays, in its order, as the remaining prompt. A weighted group of several tags stays text.
 */
export function splitArtists(style: string): { artists: StylePresetArtist[]; prompt: string } {
  const artists: StylePresetArtist[] = [], rest: string[] = [];
  // A weighted group (weight::…::) is one part, whatever commas it holds; every other part ends at a comma.
  const pieces = style.match(/\s*-?\d*\.?\d+::[\s\S]*?::\s*|[^,]+/g) ?? [];
  for (const piece of pieces) {
    const text = piece.trim();
    if (!text) continue;
    const weighted = /^(-?\d*\.?\d+)::\s*(artist:[^,]+?)\s*::$/i.exec(text);
    const plain = /^artist:[^,:]+$/i.test(text);
    if (weighted && Number.isFinite(Number(weighted[1])) && artists.length < STYLE_PRESET_ARTIST_LIMIT) artists.push({ name: weighted[2], weight: Number(weighted[1]), enabled: true });
    else if (plain && artists.length < STYLE_PRESET_ARTIST_LIMIT) artists.push({ name: text, weight: 1, enabled: true });
    else rest.push(text);
  }
  return { artists, prompt: rest.join(', ') };
}

/** Negative tags that keep writing out of an image; a Style preset holds them apart (textNegativePrompt). */
const TEXT_NEGATIVE_TAGS = new Set(['text', 'no text', 'english text', 'japanese text', 'chinese text', 'korean text', 'speech bubble', 'thought bubble', 'dialogue', 'dialogue box', 'comic', 'manga', 'sound effects', 'signature', 'watermark', 'username', 'artist name', 'logo', 'subtitles', 'caption', 'text focus', 'copyright name', 'character name', 'web address', 'dated', 'twitter username', 'patreon username', 'patreon logo', 'artist logo']);
/**
 * A negative prompt split for a Style preset: the tags that keep writing out of the image (text, speech bubble …)
 * and everything else, each in its order. A tag is compared without its weight braces and case.
 */
export function splitTextNegative(negative: string): { negativePrompt: string; textNegativePrompt: string } {
  const kept: string[] = [], text: string[] = [];
  for (const piece of negative.split(',')) {
    const tag = piece.trim();
    if (!tag) continue;
    const bare = tag.replace(/^-?\d*\.?\d+::|::$/g, '').replace(/^[{[\s]+|[}\]\s]+$/g, '').replace(/_/g, ' ').toLowerCase();
    (TEXT_NEGATIVE_TAGS.has(bare) ? text : kept).push(tag);
  }
  return { negativePrompt: kept.join(', '), textNegativePrompt: text.join(', ') };
}

/**
 * The prompt text rules of a Style preset (issue #1), one source for the window (client/src/style-preset.ts) and the
 * MCP server (novelai/src/style-preset.mjs, prepare_recipe stylePresetId). ESM with no dependencies and no host
 * access, so Vite, the server and its bundle all load it as is; the types are in style-preset-text.d.mts.
 *
 * - A prompt is read at its top-level commas: a comma inside braces, brackets, parentheses or a weighted group
 *   (weight::…::, also nested) does not split, so nothing inside a group is ever matched, removed or reordered.
 * - An artist of weight 1 is written as its name, any other weight as weight::name:: (negative weights too).
 * - The character prefix goes before a prompt once, compared at comma boundaries.
 */

/** A part of a prompt without the blanks and commas around it ('' when nothing is left). */
export const promptPart = value => typeof value === 'string' ? value.replace(/^[\s,]+|[\s,]+$/g, '') : '';
/** Prompt parts joined with ", ", empty ones left out. */
export const joinPromptParts = (...parts) => parts.map(promptPart).filter(Boolean).join(', ');

// A number right before "::" opens a weighted group. At the top level it may follow a blank ("n 0.8::p::"); inside a
// group it has to begin a tag or follow the "::" of the group ("2::a, 1.5::b::, c::", "0.5::-1::p::, q::"), so
// "1.2::year 2020::" and "1.2::artist:1000::" still close where they are written.
const OPENS_GROUP = /(?:^|[\s,{[(])-?(?:\d+\.?\d*|\.\d+)$/;
const OPENS_NESTED_GROUP = /(?:^|[,{[(]|::)\s*-?(?:\d+\.?\d*|\.\d+)$/;
/**
 * A prompt split at its top-level commas, each part as written (blanks included, so joining the parts with "," gives
 * the text back). A comma inside braces, brackets, parentheses or a weighted group (weight::…::) does not split; a
 * weighted group inside a weighted group is counted, so the outer group ends at its own "::". An unclosed group runs to
 * the end of the text.
 */
export function topLevelPromptParts(text) {
  const parts = [];
  let start = 0, depth = 0, groups = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ':' && text[i + 1] === ':') {
      const before = text.slice(start, i);
      if ((groups ? OPENS_NESTED_GROUP : OPENS_GROUP).test(before)) groups++;
      else if (groups) groups--;
      i++;
      continue;
    }
    if (groups) continue;
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}
/** The top-level tags of a prompt, trimmed, empty ones left out. */
export const promptTags = text => topLevelPromptParts(text).map(piece => piece.trim()).filter(Boolean);
const holdsRun = (tags, run) => {
  for (let i = 0; i + run.length <= tags.length; i++) if (run.every((tag, j) => tags[i + j] === tag)) return true;
  return false;
};
/** Whether `text` holds every top-level tag of `run`, in its order and next to each other (compared at comma boundaries). */
export const containsPromptRun = (text, run) => holdsRun(promptTags(text), promptTags(run));

/** `text` without its first `count` tags and the blanks and commas after them (the rest is kept as written). */
function dropLeadingTags(text, count) {
  const pieces = topLevelPromptParts(text);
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
export function characterStylePrefixed(prompt, prefix, previous = []) {
  const wanted = promptTags(promptPart(prefix)), own = promptTags(prompt);
  let rest = prompt;
  for (const earlier of previous) {
    const old = promptTags(promptPart(earlier));
    if (!old.length || (old.length === wanted.length && old.every((piece, index) => piece === wanted[index]))) continue;
    if (old.every((piece, index) => own[index] === piece)) { rest = dropLeadingTags(prompt, old.length); break; }
  }
  if (!wanted.length || holdsRun(promptTags(rest), wanted)) return rest;
  const head = wanted.join(', ');
  return rest.trim() ? `${head}, ${rest.replace(/^[\s,]+/, '')}` : head;
}

/** The artists of a preset that can be written: a name and a finite weight. */
export const writableArtists = preset => (Array.isArray(preset?.artists) ? preset.artists : [])
  .filter(artist => artist !== null && typeof artist === 'object' && typeof artist.name === 'string' && promptPart(artist.name) && Number.isFinite(artist.weight));
/** One artist as prompt text: the name at weight 1, else weight::name:: (the weight with at most four decimals). */
export function artistPromptText(artist) {
  const name = promptPart(artist.name), weight = Number(artist.weight.toFixed(4));
  return weight === 1 ? name : `${weight}::${name}::`;
}
/** The style text of a preset: its enabled artists, then its prompt. */
export const stylePresetStyleText = preset => joinPromptParts(...writableArtists(preset).filter(artist => artist.enabled === true).map(artistPromptText), preset?.prompt);

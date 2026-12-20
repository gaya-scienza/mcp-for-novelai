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

export const STYLE_PRESET_MODULE_LIMIT = 64;
/** Valid module id: 1–64 non-whitespace, non-comma chars, not starting with + or - (reserved for CLI --mods). */
export const STYLE_MODULE_ID_RE = /^(?![+-])[^\s,]{1,64}$/;

/** Normalized modules of a preset in their stored order (invalid or duplicate ids skipped; enabled defaults to true). */
export function writableModules(preset) {
  if (!Array.isArray(preset?.modules)) return [];
  const seen = new Set(), out = [];
  for (const raw of preset.modules) {
    if (raw === null || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!STYLE_MODULE_ID_RE.test(id) || seen.has(id) || out.length >= STYLE_PRESET_MODULE_LIMIT) continue;
    seen.add(id);
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
    out.push({
      id,
      name,
      enabled: raw.enabled !== false,
      prompt: promptPart(raw.prompt),
      negativePrompt: promptPart(raw.negativePrompt),
    });
  }
  return out;
}

/** Shallow-merges boolean module override maps in precedence order; returns undefined when no boolean override exists. */
export function mergeStyleMods(...maps) {
  let merged;
  for (const map of maps) {
    if (map === null || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [rawKey, value] of Object.entries(map)) {
      const key = rawKey.trim();
      if (key && typeof value === 'boolean') (merged ??= {})[key] = value;
    }
  }
  return merged;
}

/** Parses CLI --mods specifications ("-rim,+ambient" or repeatable strings) into a boolean map; throws Error on invalid syntax. */
export function parseStyleModsFlag(input) {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? [input] : [];
  const mods = {};
  let count = 0;
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('--mods takes module switches such as -rim,+ambient.');
    for (const piece of entry.split(',')) {
      const token = piece.trim();
      if (!token) continue;
      const sign = token[0] === '-' ? false : token[0] === '+' ? true : null;
      const id = sign === null ? token : token.slice(1).trim();
      if (!STYLE_MODULE_ID_RE.test(id)) {
        throw new Error(`Invalid module switch ${JSON.stringify(token)} in --mods: use +id (or id) to enable and -id to disable.`);
      }
      mods[id] = sign ?? true;
      count++;
    }
  }
  return count ? mods : undefined;
}

/** Resolves each preset module's effective state under an optional boolean override map `mods`. */
export function resolveStyleModules(preset, mods) {
  const definitions = writableModules(preset);
  const known = new Set(definitions.map(mod => mod.id));
  const map = mods !== null && typeof mods === 'object' && !Array.isArray(mods) ? mods : null;
  const modules = definitions.map(mod => ({
    ...mod,
    defaultOn: mod.enabled,
    on: map && typeof map[mod.id] === 'boolean' ? map[mod.id] : mod.enabled,
  }));
  const activeIds = modules.filter(mod => mod.on).map(mod => mod.id);
  const offIds = modules.filter(mod => !mod.on).map(mod => mod.id);
  const unknownIds = map ? Object.keys(map).map(k => k.trim()).filter((key, idx, arr) => key && arr.indexOf(key) === idx && typeof map[key] === 'boolean' && !known.has(key)) : [];
  return { modules, activeIds, offIds, unknownIds };
}

/**
 * Renders both Style and negative prompt strings of a preset for `{allowText, mods}`:
 * - Style: enabled artists -> preset.prompt -> active module prompts -> textStylePrompt (unless allowText)
 * - Negative: preset.negativePrompt -> active module negativePrompts -> textNegativePrompt (unless allowText)
 */
export function renderStylePreset(preset, options = {}) {
  const allowText = options?.allowText === true;
  const coreStyle = stylePresetStyleText(preset);
  const resolved = resolveStyleModules(preset, options?.mods);
  const active = resolved.modules.filter(mod => mod.on);
  const textStyle = allowText ? '' : promptPart(preset?.textStylePrompt);
  const stylePrompt = joinPromptParts(coreStyle, ...active.map(mod => mod.prompt), textStyle);
  const coreNegative = promptPart(preset?.negativePrompt);
  const styleNegative = joinPromptParts(coreNegative, ...active.map(mod => mod.negativePrompt));
  const textNegative = allowText ? '' : promptPart(preset?.textNegativePrompt);
  const negativePrompt = joinPromptParts(styleNegative, textNegative);
  return { coreStyle, stylePrompt, coreNegative, styleNegative, textStyle, textNegative, negativePrompt, ...resolved };
}

const startsWithTags = (haystack, needle, offset = 0) =>
  offset + needle.length <= haystack.length && needle.every((tag, idx) => haystack[offset + idx] === tag);

/**
 * Reversibly matches live `(styleText, negativeText?)` back to `preset`'s `{mods, allowText}` when `styleText` equals
 * an expansion of `preset`. Tries exact negative match first, then negative-prefix match (preserving user-appended
 * trailing negative tags), then Style-only match (when negativePrompt is locked or hand-edited). Returns null on mismatch.
 */
export function matchStylePresetApplication(preset, styleText, negativeText, options = {}) {
  const liveStyle = promptTags(typeof styleText === 'string' ? styleText : '');
  if (!liveStyle.length) return null;
  const coreStyle = promptTags(stylePresetStyleText(preset));
  if (!startsWithTags(liveStyle, coreStyle, 0)) return null;

  const definitions = writableModules(preset);
  const textS = promptTags(promptPart(preset?.textStylePrompt));
  const textN = promptTags(promptPart(preset?.textNegativePrompt));
  const hasTextBlock = textS.length > 0 || textN.length > 0;
  const preferredAllowText = typeof options?.preferredAllowText === 'boolean' ? options.preferredAllowText : false;
  const blocks = [
    ...definitions.map(mod => ({ kind: 'module', id: mod.id, defaultOn: mod.enabled, sTags: promptTags(mod.prompt), nTags: promptTags(mod.negativePrompt) })),
    ...(hasTextBlock ? [{ kind: 'text', id: '@text', defaultOn: !preferredAllowText, sTags: textS, nTags: textN }] : []),
  ];

  const hasNegInput = typeof negativeText === 'string';
  const liveNeg = hasNegInput ? promptTags(negativeText) : [];
  const coreNeg = promptTags(promptPart(preset?.negativePrompt));

  const runDp = mode => {
    const checkNeg = mode !== 'none';
    if (checkNeg && (!hasNegInput || !startsWithTags(liveNeg, coreNeg, 0))) return null;
    let states = new Map([[`${coreStyle.length}:${checkNeg ? coreNeg.length : 0}`, { sPos: coreStyle.length, nPos: checkNeg ? coreNeg.length : 0, choices: [] }]]);
    for (const block of blocks) {
      const next = new Map();
      const sEmpty = block.sTags.length === 0, nEmpty = !checkNeg || block.nTags.length === 0;
      for (const state of states.values()) {
        if (sEmpty && nEmpty) {
          const inferred = !checkNeg && hasNegInput && block.nTags.length > 0
            ? containsPromptRun(negativeText, block.nTags.join(', '))
            : block.defaultOn;
          const key = `${state.sPos}:${state.nPos}`;
          if (!next.has(key)) next.set(key, { sPos: state.sPos, nPos: state.nPos, choices: [...state.choices, inferred] });
          continue;
        }
        for (const on of [block.defaultOn, !block.defaultOn]) {
          if (on) {
            if (!startsWithTags(liveStyle, block.sTags, state.sPos)) continue;
            if (checkNeg && !startsWithTags(liveNeg, block.nTags, state.nPos)) continue;
            const sPos = state.sPos + block.sTags.length, nPos = state.nPos + (checkNeg ? block.nTags.length : 0);
            const key = `${sPos}:${nPos}`;
            if (!next.has(key)) next.set(key, { sPos, nPos, choices: [...state.choices, true] });
          } else {
            const key = `${state.sPos}:${state.nPos}`;
            if (!next.has(key)) next.set(key, { sPos: state.sPos, nPos: state.nPos, choices: [...state.choices, false] });
          }
        }
      }
      states = next;
      if (!states.size) return null;
    }
    let best = null;
    for (const state of states.values()) {
      if (state.sPos !== liveStyle.length) continue;
      if (mode === 'exact' && state.nPos !== liveNeg.length) continue;
      if (mode === 'prefix' && state.nPos > liveNeg.length) continue;
      if (!best || state.nPos > best.nPos) best = state;
    }
    if (!best) return null;
    const mods = {};
    let allowText = preferredAllowText;
    blocks.forEach((block, idx) => {
      if (block.kind === 'module') mods[block.id] = best.choices[idx];
      else allowText = !best.choices[idx];
    });
    const negativeTail = mode === 'prefix' && best.nPos < liveNeg.length
      ? topLevelPromptParts(negativeText).map(p => p.trim()).filter(Boolean).slice(best.nPos).join(', ')
      : '';
    return { mods, allowText, hasTextBlock, negativeMatched: mode, negativeTail };
  };

  if (hasNegInput) {
    const exact = runDp('exact');
    if (exact) return exact;
    const prefix = runDp('prefix');
    if (prefix) return prefix;
  }
  return runDp('none');
}

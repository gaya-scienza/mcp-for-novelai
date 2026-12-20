import { useAppStore } from '../store';
import { supportsNAIModelMode, type GenerateParams, type ModelMode, type NaiDesktopApi } from '../types';
import { characterStylePrefixed, joinPromptParts, matchStylePresetApplication, renderStylePreset, stylePresetApplication, type MatchedStylePresetApplication, type StyleMods, type StylePresetLike } from '../style-preset';
import { sameValues, type GuardedStep } from './guarded-undo';
import { setPromptField, type RecipeScope } from './scope';

/**
 * How a Style preset is applied on the canvas, as the user last chose (two settings). keepLocked: a locked Style or
 * negative prompt of the base recipe is left as it is (the canvas's own picker); without it a locked field takes the
 * preset's text and its saved copy follows (the library's apply, unchanged). `mods` switches modules off or on
 * over the preset's defaults (absent: each module as the preset has it).
 */
export interface StylePresetApplyOptions { withParams: boolean; allowText: boolean; keepLocked?: boolean; mods?: StyleMods }
export const stylePresetApplyOptions = (settings: { stylePresetApplyParams?: boolean; stylePresetAllowText?: boolean } | null | undefined): StylePresetApplyOptions =>
  ({ withParams: settings?.stylePresetApplyParams === true, allowText: settings?.stylePresetAllowText === true });

type State = ReturnType<typeof useAppStore.getState>;
type Store = Pick<State, 'settings' | 'params' | 'inpaintRecipe' | 'setParam' | 'setInpaintRecipeParam' | 'charCaptions' | 'updateCharCaption'>;
export type LockableField = 'stylePrompt' | 'negativePrompt';

/** The values one step of the canvas can change in a recipe, the first character, and the model family. */
export interface RecipeFields {
  recipe: Partial<GenerateParams>;
  character?: { id: string; prompt: string | null };
  modelMode?: ModelMode;
  locked?: LockableField[];
}

/** What the store changes beside a written key (src/store.ts setParam): an undo puts these back too. */
const FOLLOWERS: Partial<Record<keyof GenerateParams, (keyof GenerateParams)[]>> = {
  model: ['qualityPreset', 'qualityToggle', 'transparentBackground', 'effort'],
  qualityPreset: ['qualityToggle'],
  qualityToggle: ['qualityPreset'],
};
export const withFollowers = (keys: Iterable<keyof GenerateParams>) => {
  const all = new Set<keyof GenerateParams>();
  for (const key of keys) { all.add(key); FOLLOWERS[key]?.forEach(follower => all.add(follower)); }
  return [...all];
};

/** Undo of a discarded inpaint recipe must never fall through to the shared base recipe. */
const recipeOf = (state: Pick<Store, 'params' | 'inpaintRecipe'>, scope: RecipeScope) => scope === 'inpaint' ? state.inpaintRecipe : state.params;
export const pickRecipe = (state: Pick<Store, 'params' | 'inpaintRecipe'>, scope: RecipeScope, keys: readonly (keyof GenerateParams)[]): Partial<GenerateParams> => {
  const recipe = recipeOf(state, scope);
  return recipe ? Object.fromEntries(keys.map(key => [key, recipe[key]])) : {};
};

/**
 * Writes recipe values back through the store's setters, in an order the setters keep: the model first (it resets
 * quality, transparency and effort), the quality switch before the quality preset (the preset decides), the rest
 * after; an absent effort is High. A base Style or negative prompt goes through the lock-aware setter. Values equal
 * to the current ones are skipped. The separate inpaint recipe takes no model (it follows the inpaint model).
 */
export function writeRecipeFields(scope: RecipeScope, values: Partial<GenerateParams>) {
  const inpaint = scope === 'inpaint';
  if (inpaint && !useAppStore.getState().inpaintRecipe) return;
  const rank = (key: string) => key === 'model' ? 0 : key === 'qualityToggle' ? 1 : key === 'qualityPreset' ? 2 : 3;
  const keys = (Object.keys(values) as (keyof GenerateParams)[]).sort((a, b) => rank(a) - rank(b));
  for (const key of keys) {
    const now = useAppStore.getState(), current = (inpaint ? now.inpaintRecipe : now.params) as Partial<GenerateParams> | null;
    const value = key === 'effort' ? values.effort ?? 'high' : values[key];
    if (current && sameValues(current[key] ?? (key === 'effort' ? 'high' : undefined), value)) continue;
    if (inpaint) { if (key !== 'model') now.setInpaintRecipeParam(key, value as never); }
    else if (key === 'stylePrompt' || key === 'negativePrompt') setPromptField('base', key, value as string);
    else now.setParam(key, value as never);
  }
}

/** Puts the model family back as the picker sets it (shown at once, then saved; a refused save reloads the host's). */
function restoreModelMode(mode: ModelMode, api: Pick<NaiDesktopApi, 'setSetting'>) {
  const state = useAppStore.getState();
  if (state.settings) useAppStore.setState({ settings: { ...state.settings, modelMode: mode } });
  void Promise.resolve(api.setSetting('modelMode', mode)).catch(() => useAppStore.getState().refreshSettings());
}

/** The undo of a step that wrote these fields: null when it changed nothing. */
export function recipeStep(scope: RecipeScope, read: () => RecipeFields, before: RecipeFields, after: RecipeFields, api?: Pick<NaiDesktopApi, 'setSetting'>): GuardedStep<RecipeFields> | null {
  if (sameValues(before, after)) return null;
  return {
    read, after,
    restore: () => {
      writeRecipeFields(scope, before.recipe);
      if (before.character && before.character.prompt !== null) useAppStore.getState().updateCharCaption(before.character.id, { prompt: before.character.prompt });
      if (before.modelMode && before.modelMode !== after.modelMode) restoreModelMode(before.modelMode, api ?? window.naiDesktop);
    },
  };
}

/** What applying a Style preset did: the parts written, the locked fields kept, and its undo (null: nothing changed). */
export interface StylePresetWritten {
  style: boolean;
  negative: boolean;
  params: (keyof GenerateParams)[];
  character: boolean;
  kept: LockableField[];
  step: GuardedStep<RecipeFields> | null;
}

/**
 * Applies a Style preset to the recipe of a scope (issue #1), from the canvas's own picker and from the library: its
 * style (enabled artists, then its prompt) replaces the Style; its negative text replaces the negative prompt when
 * the preset has any that takes effect (a preset without negative text leaves the negative prompt alone); with
 * `withParams` its recommended sampling settings are set too. The size, the prompt, the characters and the seed are
 * never touched, except that a preset's characterStylePrompt goes before the first character's prompt when there is
 * a first character with a prompt (no character is made; one that already holds the prefix is left; the prefix of the
 * preset whose Style the recipe had until now is taken off first). The inpaint scope never changes characters.
 *
 * Locks (base recipe only; the separate inpaint recipe has none): with `keepLocked` a locked Style or negative prompt
 * stays as it is, and a kept Style also keeps the first character's style prefix (it belongs to that Style). Without
 * it a locked field takes the text and updates its saved copy, as any edit of it does. Every host write (saved
 * copies, the model family of a recommended model) happens before anything of the recipe changes, so a failure
 * there leaves the canvas as it was; then everything is written at once. The separate inpaint recipe follows the
 * inpaint model, so a recommended model is not applied there.
 */
export async function applyStylePresetToCanvas(preset: StylePresetLike, scope: RecipeScope, options: StylePresetApplyOptions,
  store: Store = useAppStore.getState(), api: Pick<NaiDesktopApi, 'setSetting'> = window.naiDesktop): Promise<StylePresetWritten> {
  const application = stylePresetApplication(preset, options), inpaint = scope === 'inpaint' && !!store.inpaintRecipe;
  // Read live state after the host writes when this is the app's store; a caller's own store object is read as given.
  const current: () => Store = store === useAppStore.getState() ? () => useAppStore.getState() : () => store;
  // The presets whose Style the recipe has before this one is applied (any module switches, with or without their text part).
  const before = String((inpaint ? store.inpaintRecipe!.stylePrompt : store.params?.stylePrompt) ?? '').trim();
  const previous = before ? (store.settings?.stylePromptPresets ?? [])
    .filter(other => matchStylePresetApplication(other, before) !== null)
    .map(other => other.characterStylePrompt) : [];
  const locked = (key: LockableField) => !inpaint && !!(key === 'stylePrompt' ? store.settings?.lockStylePrompt : store.settings?.lockNegativePrompt);

  // The plan: what is written, what a lock keeps, and the model family a recommended model needs.
  const writes: [keyof GenerateParams, unknown][] = [], kept: LockableField[] = [];
  const plan = (key: LockableField, value: string) => { if (options.keepLocked && locked(key)) kept.push(key); else writes.push([key, value]); };
  plan('stylePrompt', application.stylePrompt);
  if (application.negativePrompt !== undefined) plan('negativePrompt', application.negativePrompt);
  const params: (keyof GenerateParams)[] = [];
  let modelMode: ModelMode | undefined;
  for (const [key, value] of Object.entries(application.params) as [keyof GenerateParams, never][]) {
    if (key === 'model') {
      if (inpaint) continue;
      // A model of the other family (anime / furry) switches the family too, as choosing it by hand would.
      const mode: ModelMode = store.settings?.modelMode ?? 'anime';
      if (!supportsNAIModelMode(value, mode)) {
        const next: ModelMode = mode === 'anime' ? 'furry' : 'anime';
        if (!supportsNAIModelMode(value, next)) continue;
        modelMode = next;
      }
    }
    writes.push([key, value]);
    params.push(key);
  }

  // Host writes first: a failure throws before the recipe changes.
  const style = writes.some(([key]) => key === 'stylePrompt'), negative = writes.some(([key]) => key === 'negativePrompt');
  if (style && locked('stylePrompt')) await api.setSetting('savedStylePrompt', application.stylePrompt);
  if (negative && locked('negativePrompt')) await api.setSetting('savedNegativePrompt', application.negativePrompt!);
  if (modelMode) await api.setSetting('modelMode', modelMode);

  // The first character's style prefix, unless the inpaint scope or a kept Style.
  const first = scope === 'inpaint' || kept.includes('stylePrompt') ? undefined : current().charCaptions?.[0];
  const prefixed = first && first.prompt.trim() ? characterStylePrefixed(first.prompt, preset.characterStylePrompt, previous) : undefined;
  const character = !!first && prefixed !== undefined && prefixed !== first.prompt;

  const keys = withFollowers(writes.map(([key]) => key));
  const read = (): RecipeFields => {
    const state = current();
    return {
      recipe: pickRecipe(state, scope, keys),
      ...(options.keepLocked && !inpaint ? { locked: (['stylePrompt', 'negativePrompt'] as const).filter(key =>
        keys.includes(key) && (key === 'stylePrompt' ? state.settings?.lockStylePrompt : state.settings?.lockNegativePrompt)) } : {}),
      ...(character ? { character: { id: first!.id, prompt: state.charCaptions.find(caption => caption.id === first!.id)?.prompt ?? null } } : {}),
      ...(modelMode ? { modelMode: state.settings?.modelMode ?? 'anime' } : {}),
    };
  };
  const was = { ...read(), ...(modelMode ? { modelMode: store.settings?.modelMode ?? 'anime' } : {}) };
  const target = current();
  for (const [key, value] of writes) {
    if (inpaint) target.setInpaintRecipeParam(key, value as never); else target.setParam(key, value as never);
  }
  if (character) target.updateCharCaption(first!.id, { prompt: prefixed! });
  // The family is read back by the caller (refreshSettings); the step expects the one just saved.
  const after = { ...read(), ...(modelMode ? { modelMode } : {}) };
  return { style, negative, params, character, kept, step: recipeStep(scope, read, was, after, api) };
}

/** What switching a module (or the text choice) of the preset in use did: the texts written, the ones kept, its undo. */
export interface StyleModuleToggled { style: boolean; negative: boolean; kept: LockableField[]; step: GuardedStep<RecipeFields> | null }

/**
 * Switches modules (or the text choice) of the preset the recipe's Style is an application of (`match`, read from the
 * live texts by matchStylePresetApplication). The texts are the only state: the preset is rendered as it was matched
 * and as switched, and only a text that changes is written. Never touches the settings, the model family or the
 * characters.
 * - Style: the new rendering, unless the base Style is locked (then kept).
 * - Negative: the new rendering, with the user's own tags after the preset's (match.negativeTail) kept after it;
 *   kept when the base negative is locked or no longer begins with the preset's (negativeMatched 'none').
 */
export function toggleStylePresetOnCanvas(preset: StylePresetLike, match: MatchedStylePresetApplication, next: { mods?: Record<string, boolean>; allowText?: boolean }, scope: RecipeScope,
  store: Store = useAppStore.getState(), api?: Pick<NaiDesktopApi, 'setSetting'>): StyleModuleToggled {
  const inpaint = scope === 'inpaint' && !!store.inpaintRecipe, where: RecipeScope = inpaint ? 'inpaint' : 'base';
  const current: () => Store = store === useAppStore.getState() ? () => useAppStore.getState() : () => store;
  const was = renderStylePreset(preset, { allowText: match.allowText, mods: match.mods });
  const now = renderStylePreset(preset, { allowText: next.allowText ?? match.allowText, mods: next.mods ?? match.mods });
  const locked = (key: LockableField) => !inpaint && !!(key === 'stylePrompt' ? store.settings?.lockStylePrompt : store.settings?.lockNegativePrompt);
  const writes: [LockableField, string][] = [], kept: LockableField[] = [];
  if (now.stylePrompt !== was.stylePrompt) {
    if (locked('stylePrompt')) kept.push('stylePrompt'); else writes.push(['stylePrompt', now.stylePrompt]);
  }
  if (now.negativePrompt !== was.negativePrompt) {
    if (locked('negativePrompt') || match.negativeMatched === 'none') kept.push('negativePrompt');
    else writes.push(['negativePrompt', match.negativeMatched === 'prefix' && match.negativeTail ? joinPromptParts(now.negativePrompt, match.negativeTail) : now.negativePrompt]);
  }
  const keys = writes.map(([key]) => key);
  // A lock placed after the switch refuses its undo (as applying a preset's does).
  const read = (): RecipeFields => {
    const state = current();
    return { recipe: pickRecipe(state, where, keys), ...(inpaint ? {} : { locked: keys.filter(key => key === 'stylePrompt' ? state.settings?.lockStylePrompt : state.settings?.lockNegativePrompt) }) };
  };
  const before = read(), target = current();
  for (const [key, value] of writes) {
    if (inpaint) target.setInpaintRecipeParam(key, value); else target.setParam(key, value);
  }
  return { style: keys.includes('stylePrompt'), negative: keys.includes('negativePrompt'), kept, step: recipeStep(where, read, before, read(), api) };
}

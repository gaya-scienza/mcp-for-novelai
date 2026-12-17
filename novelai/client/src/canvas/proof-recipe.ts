import type { CharCaption, GenerateParams, HistoryItem } from '../types';
import type { UiStringKey } from '../ui/strings';

/** One side of a recipe comparison: a saved image, or the manuscript on the canvas (seed null = random). */
export type RecipeSide = Readonly<{
  params: Partial<GenerateParams>;
  seed: number | null;
  characters: ReadonlyArray<{ prompt: string; negativePrompt?: string; useCoords?: boolean; x?: number; y?: number }> | null;
}>;

/** Null for an image that never recorded its settings (an import): there is nothing to compare. */
export const historyRecipe = (history: HistoryItem): RecipeSide | null => !history.params ? null : ({
  params: { ...history.params, model: history.params.model ?? history.model as GenerateParams['model'] },
  seed: history.actualSeed ?? history.params.seed ?? null,
  characters: history.characterSnapshot?.captions ?? (history.characterPrompts ? history.characterPrompts.map(prompt => ({ prompt })) : null),
});
export const draftRecipe = (params: GenerateParams, characters: readonly CharCaption[]): RecipeSide => ({
  params, seed: params.seedMode === 'random' ? null : params.seed, characters,
});

export type RecipeField = 'positive' | 'style' | 'negative' | 'characters' | 'charNegative' | 'seed' | 'model' | 'size'
  | 'effort' | 'steps' | 'cfgScale' | 'cfgRescale' | 'sampler' | 'noiseSchedule' | 'ucPreset' | 'qualityPreset' | 'variety' | 'smea' | 'smeaDyn' | 'transparentBackground';
/** `id` and `kind` are the draft review's, so values print as they do there. */
export type RecipeChange = { field: RecipeField; id: string; kind: 'text' | 'value' | 'size' | 'seed'; before: unknown; after: unknown };

export const RECIPE_LABEL: Record<RecipeField, UiStringKey> = {
  positive: 'cv.proof.f.positive', style: 'cv.proof.f.style', negative: 'cv.proof.f.negative', characters: 'cv.proof.f.chars',
  charNegative: 'cv.proof.f.charNegative', seed: 'cv.proof.f.seed', model: 'cv.f.model', size: 'cv.f.size', steps: 'cv.f.steps', effort: 'cv.effort',
  cfgScale: 'cv.f.cfgScale', cfgRescale: 'cv.f.cfgRescale', sampler: 'cv.f.sampler', noiseSchedule: 'cv.f.noiseSchedule',
  ucPreset: 'cv.f.ucPreset', qualityPreset: 'cv.f.qualityPreset', variety: 'cv.f.variety', smea: 'cv.f.smea', smeaDyn: 'cv.smeaDyn', transparentBackground: 'cv.f.transparentBackground',
};

const SCALARS = ['steps', 'cfgScale', 'cfgRescale', 'sampler', 'noiseSchedule', 'ucPreset', 'variety', 'smea', 'smeaDyn', 'transparentBackground'] as const;
const joined = (list: RecipeSide['characters'], key: 'prompt' | 'negativePrompt') => list?.map(caption => {
  const position = key === 'prompt' && caption.useCoords ? ` (${caption.x}, ${caption.y})` : '';
  return (caption[key] ?? '') + position;
}).join(' | ') ?? null;
const quality = (params: Partial<GenerateParams>) => params.qualityToggle === false ? 'none' : params.qualityPreset;

/** Field by field, in reading order. A field one side never recorded (an older image) is not a difference. */
export function recipeDiff(a: RecipeSide, b: RecipeSide): RecipeChange[] {
  const out: RecipeChange[] = [];
  const text = (field: RecipeField, id: string, before: string | null | undefined, after: string | null | undefined) => {
    if (before == null || after == null || before === after) return;
    out.push({ field, id, kind: 'text', before, after });
  };
  text('positive', 'params.positivePrompt', a.params.positivePrompt, b.params.positivePrompt);
  text('style', 'params.stylePrompt', a.params.stylePrompt, b.params.stylePrompt);
  text('negative', 'params.negativePrompt', a.params.negativePrompt, b.params.negativePrompt);
  if (a.characters && b.characters) {
    const before = joined(a.characters, 'prompt'), after = joined(b.characters, 'prompt');
    if (before !== after || a.characters.length !== b.characters.length) out.push({ field: 'characters', id: 'charCaptions', kind: 'text', before, after });
    text('charNegative', 'charNegative', joined(a.characters, 'negativePrompt'), joined(b.characters, 'negativePrompt'));
  }
  if (a.seed !== b.seed) out.push({ field: 'seed', id: 'params.seed', kind: 'seed',
    before: { seed: a.seed ?? undefined, seedMode: a.seed === null ? 'random' : 'fixed' }, after: { seed: b.seed ?? undefined, seedMode: b.seed === null ? 'random' : 'fixed' } });
  const value = (field: RecipeField, before: unknown, after: unknown, id = `params.${field}`) => {
    if (before === undefined || after === undefined || before === after) return;
    out.push({ field, id, kind: 'value', before, after });
  };
  value('model', a.params.model, b.params.model);
  value('effort', a.params.effort ?? 'high', b.params.effort ?? 'high');
  if (a.params.width && a.params.height && b.params.width && b.params.height && (a.params.width !== b.params.width || a.params.height !== b.params.height)) {
    out.push({ field: 'size', id: 'params.size', kind: 'size', before: { width: a.params.width, height: a.params.height }, after: { width: b.params.width, height: b.params.height } });
  }
  for (const key of SCALARS) value(key, a.params[key], b.params[key]);
  value('qualityPreset', quality(a.params), quality(b.params));
  return out;
}

/** 「正面 · 画风 · 角色 · Seed」: at most four names, then an ellipsis. */
export function recipeSummary(changes: readonly RecipeChange[], label: (field: RecipeField) => string, limit = 4) {
  const names = changes.slice(0, limit).map(change => label(change.field));
  return changes.length > limit ? `${names.join(' · ')} …` : names.join(' · ');
}

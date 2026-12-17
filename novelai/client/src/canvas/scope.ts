import { useCallback } from 'react';
import { useAppStore } from '../store';
import type { GenerateParams } from '../types';
import type { CreativeMode } from '../app/workbench-navigation';
import { adaptiveNAIImageSize } from '../nai-dimensions';

/**
 * Which recipe a section edits (the old PromptAndParams paramsScope): base = the canvas's parameters (Txt2Img,
 * Img2Img, Enhance and the shared fields of the legacy inpaint); inpaint = the separate inpaint recipe, when it exists.
 */
export type RecipeScope = 'base' | 'inpaint';

/** The recipe of a scope and its setter (the old useScopedParams, unchanged). */
export function useRecipe(scope: RecipeScope) {
  const base = useAppStore(state => state.params);
  const recipe = useAppStore(state => state.inpaintRecipe);
  const setParam = useCallback(<K extends keyof GenerateParams>(key: K, value: GenerateParams[K]) => {
    const state = useAppStore.getState();
    if (scope === 'inpaint') state.setInpaintRecipeParam(key, value);
    else state.setParam(key, value);
  }, [scope]);
  return { params: scope === 'inpaint' && recipe ? recipe : base, setParam };
}

/**
 * The old setLockedAwareParam: a text field of a scope. In the base recipe a locked Style or negative prompt also
 * updates its saved copy; the separate inpaint recipe has no locks.
 */
export function setPromptField(scope: RecipeScope, key: 'stylePrompt' | 'positivePrompt' | 'negativePrompt', value: string) {
  const state = useAppStore.getState();
  if (scope === 'inpaint') { state.setInpaintRecipeParam(key, value); return; }
  state.setParam(key, value);
  if (key === 'stylePrompt' && state.settings?.lockStylePrompt) void window.naiDesktop.setSetting('savedStylePrompt', value);
  else if (key === 'negativePrompt' && state.settings?.lockNegativePrompt) void window.naiDesktop.setSetting('savedNegativePrompt', value);
}

/** An override of the positive prompt (legacy inpaint: its own positive prompt beside the shared base fields). */
export interface PositiveOverride { value: string; onChange(next: string): void }

/** The image frozen by the manual click, which can differ from the most recent result on the stage. */
export function generationSource(state: ReturnType<typeof useAppStore.getState>, mode: CreativeMode) {
  if (mode === 't2i' || !state.workbenchImage) return null;
  const original = (mode === 'i2i' && state.i2iSourceMode === 'original') || (mode === 'inpaint' && state.inpaintSourceMode === 'original');
  return original ? state.i2iOriginalImage ?? state.workbenchImage : state.workbenchImage;
}

export function useGenerationSource(mode: CreativeMode) {
  return useAppStore(state => generationSource(state, mode));
}

/** The size controls, position pad and jump strip all describe the same output. */
export function useCanvasSize(mode: 't2i' | 'i2i' | 'inpaint', params: Pick<GenerateParams, 'width' | 'height'>) {
  const source = useGenerationSource(mode);
  const sizeMode = useAppStore(state => state.i2iSizeMode);
  const adaptive = mode === 'i2i' && sizeMode === 'adaptive' && !!source;
  const size = adaptive ? adaptiveNAIImageSize(source.width, source.height, params) : mode === 'inpaint' ? source : params;
  return { source, sizeMode, adaptive, size };
}

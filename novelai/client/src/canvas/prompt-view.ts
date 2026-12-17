import { create } from 'zustand';
import type { RecipeSide } from './proof-recipe';

export type PromptViewMode = 'blocks' | 'text';

export interface PromptViewState {
  mode: PromptViewMode;
  gloss: boolean;
  setMode(mode: PromptViewMode): void;
  toggleGloss(): void;
}

export const usePromptView = create<PromptViewState>((set) => ({
  mode: 'blocks',
  gloss: true,
  setMode: (mode) => set({ mode }),
  toggleGloss: () => set((state) => ({ gloss: !state.gloss })),
}));

export interface ActiveProofCandidate {
  id: string;
  label: string;
  recipe: RecipeSide | null;
}

export const useActiveProofCandidate = create<ActiveProofCandidate | null>(() => null);

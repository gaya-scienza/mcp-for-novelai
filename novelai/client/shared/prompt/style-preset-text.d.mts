// Types of style-preset-text.mjs (the prompt text rules of a Style preset shared by the window and the MCP server).
export interface PromptArtistLike { name: string; weight: number; enabled?: boolean }
export interface PromptModuleLike { id: string; name?: string; enabled?: boolean; prompt?: string; negativePrompt?: string }
export interface NormalizedStyleModule { id: string; name: string; enabled: boolean; prompt: string; negativePrompt: string }
export interface ResolvedStyleModule extends NormalizedStyleModule { defaultOn: boolean; on: boolean }
export interface ResolvedStyleModules {
  modules: ResolvedStyleModule[];
  activeIds: string[];
  offIds: string[];
  unknownIds: string[];
}
export interface RenderedStylePreset extends ResolvedStyleModules {
  coreStyle: string;
  stylePrompt: string;
  coreNegative: string;
  styleNegative: string;
  textStyle: string;
  textNegative: string;
  negativePrompt: string;
}
export interface MatchedStylePresetApplication {
  mods: Record<string, boolean>;
  allowText: boolean;
  hasTextBlock: boolean;
  negativeMatched: 'exact' | 'prefix' | 'none';
  negativeTail: string;
}

export declare const STYLE_PRESET_MODULE_LIMIT: 64;
export declare const STYLE_MODULE_ID_RE: RegExp;
export declare const promptPart: (value: unknown) => string;
export declare const joinPromptParts: (...parts: unknown[]) => string;
export declare function topLevelPromptParts(text: string): string[];
export declare const promptTags: (text: string) => string[];
export declare const containsPromptRun: (text: string, run: string) => boolean;
export declare function characterStylePrefixed(prompt: string, prefix: unknown, previous?: readonly unknown[]): string;
export declare const writableArtists: <A extends PromptArtistLike>(preset: { artists?: readonly A[] | null } | null | undefined) => A[];
export declare function artistPromptText(artist: Pick<PromptArtistLike, 'name' | 'weight'>): string;
export declare const stylePresetStyleText: (preset: { prompt?: unknown; artists?: readonly PromptArtistLike[] | null } | null | undefined) => string;
export declare function writableModules(preset: { modules?: readonly PromptModuleLike[] | null } | null | undefined): NormalizedStyleModule[];
export declare function mergeStyleMods(...maps: Array<Record<string, boolean | undefined> | null | undefined>): Record<string, boolean> | undefined;
export declare function parseStyleModsFlag(input: string | readonly string[] | null | undefined): Record<string, boolean> | undefined;
export declare function resolveStyleModules(preset: { modules?: readonly PromptModuleLike[] | null } | null | undefined, mods?: Record<string, boolean> | null): ResolvedStyleModules;
export declare function renderStylePreset(
  preset: {
    prompt?: unknown;
    artists?: readonly PromptArtistLike[] | null;
    modules?: readonly PromptModuleLike[] | null;
    negativePrompt?: unknown;
    textStylePrompt?: unknown;
    textNegativePrompt?: unknown;
  } | null | undefined,
  options?: { allowText?: boolean; mods?: Record<string, boolean> | null },
): RenderedStylePreset;
export declare function matchStylePresetApplication(
  preset: {
    prompt?: unknown;
    artists?: readonly PromptArtistLike[] | null;
    modules?: readonly PromptModuleLike[] | null;
    negativePrompt?: unknown;
    textStylePrompt?: unknown;
    textNegativePrompt?: unknown;
  } | null | undefined,
  styleText: string,
  negativeText?: string,
  options?: { preferredAllowText?: boolean },
): MatchedStylePresetApplication | null;

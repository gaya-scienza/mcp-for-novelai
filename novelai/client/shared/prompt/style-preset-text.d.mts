// Types of style-preset-text.mjs (the prompt text rules of a Style preset shared by the window and the MCP server).
export interface PromptArtistLike { name: string; weight: number; enabled?: boolean }
export declare const promptPart: (value: unknown) => string;
export declare const joinPromptParts: (...parts: unknown[]) => string;
export declare function topLevelPromptParts(text: string): string[];
export declare const promptTags: (text: string) => string[];
export declare const containsPromptRun: (text: string, run: string) => boolean;
export declare function characterStylePrefixed(prompt: string, prefix: unknown, previous?: readonly unknown[]): string;
export declare const writableArtists: <A extends PromptArtistLike>(preset: { artists?: readonly A[] | null } | null | undefined) => A[];
export declare function artistPromptText(artist: Pick<PromptArtistLike, 'name' | 'weight'>): string;
export declare const stylePresetStyleText: (preset: { prompt?: unknown; artists?: readonly PromptArtistLike[] | null } | null | undefined) => string;

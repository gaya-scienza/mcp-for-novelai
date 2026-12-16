import type { InputOrigin } from "../types";

/**
 * Where the inputs of a generation came from (a 参考图, a history image, a file, the canvas), sent beside the request
 * (never inside params/extras, never to NovelAI): the host records them in the image's inputSnapshot. The arrays
 * follow extras.vibeImages / extras.preciseReferences index for index; null (or a missing field) is an origin the
 * window does not know, which the host records as a file or canvas input.
 */
export interface InputOrigins {
  source?: InputOrigin;
  vibeImages?: Array<InputOrigin | null>;
  preciseReferences?: Array<InputOrigin | null>;
}

type WithOrigin = { origin?: InputOrigin } | null | undefined;
const known = (items: readonly WithOrigin[]) => items.some(item => !!item?.origin);
const originsOf = (items: readonly WithOrigin[]) => items.map(item => item?.origin ? structuredClone(item.origin) : null);

/** The origins of a request's inputs; undefined when none is known. references: false for modes without references. */
export function inputOriginsOf(state: { vibeImages?: readonly WithOrigin[]; preciseReferences?: readonly WithOrigin[] }, source?: WithOrigin, references = true): InputOrigins | undefined {
  const vibes = references ? state.vibeImages ?? [] : [], precise = references ? state.preciseReferences ?? [] : [];
  const result: InputOrigins = {
    ...(source?.origin ? { source: structuredClone(source.origin) } : {}),
    ...(known(vibes) ? { vibeImages: originsOf(vibes) } : {}),
    ...(known(precise) ? { preciseReferences: originsOf(precise) } : {}),
  };
  return Object.keys(result).length ? result : undefined;
}

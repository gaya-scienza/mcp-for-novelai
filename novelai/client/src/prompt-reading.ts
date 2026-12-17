import { topLevelPromptParts } from '../shared/prompt/style-preset-text.mjs';

/** UTF-16 offsets into the original prompt. Separators include all surrounding whitespace. */
export interface PromptToken {
  kind: 'tag' | 'prose' | 'separator';
  start: number;
  end: number;
  text: string;
}

const TAG_SYNTAX = /::|[{}\[\]()<>_|*]|\bartist:/i;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{6,}/u;
const CJK_SENTENCE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}[。！？.!?]/u;

/** This is a typeface choice only. Prompt syntax always wins over natural-language cues. */
function register(text: string): PromptToken['kind'] {
  if (TAG_SYNTAX.test(text)) return 'tag';
  if (CJK.test(text) || CJK_SENTENCE.test(text)) return 'prose';
  const words = text.match(/\b[a-z]+(?:['’-][a-z]+)*\b/gi)?.length ?? 0;
  return words >= 6 || (words >= 2 && /[.!?]$/.test(text)) ? 'prose' : 'tag';
}

/** Split only where the shared prompt grammar allows it. Mask literal commas and angle groups
 * on a same-length copy; even surrogate pairs occupy exactly their original number of code units. */
export function tokenizePrompt(raw: string): PromptToken[] {
  const masked = raw.replace(/\\\\|\\,|<[^<>]*>/g, match => 'x'.repeat(match.length));
  const tokens: PromptToken[] = [];
  let cursor = 0, emitted = 0;
  function emit(end: number, separator: boolean) {
    if (emitted === end) return;
    const text = raw.slice(emitted, end);
    tokens.push({ start: emitted, end, text, kind: separator ? 'separator' : register(text) });
    emitted = end;
  }
  for (const part of topLevelPromptParts(masked)) {
    const start = cursor + part.length - part.trimStart().length;
    const end = cursor + part.trimEnd().length;
    if (end > start) {
      emit(start, true);
      emit(end, false);
    }
    cursor += part.length + 1; // The shared splitter omits one top-level ASCII comma.
  }
  emit(raw.length, true);
  return tokens;
}

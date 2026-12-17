// Weighting a prompt in place. NovelAI reads {} as ×1.05 and [] as ÷1.05 per layer, and `w::text::` as an explicit
// multiplier. The editor works on the original text: it finds the span under the caret or selection, reads the weight
// syntax written around it, and replaces only that span, so every other character (line breaks, blank lines, spaces,
// commas) stays as written. The caller passes the prompt's original-text spans (tokenizePrompt, prompt-reading.ts):
// this file is also compiled into the main process (electron/library/history-tags.ts), which cannot load that ESM.

export type Weight = { kind: 'brace'; level: number } | { kind: 'number'; value: number };

/** A span of the prompt as tokenizePrompt reads it. */
export interface WeightToken { kind: 'tag' | 'prose' | 'separator'; start: number; end: number }

export interface WeightTarget {
  /** The span the weight syntax and its text cover: [start, end) is what a change replaces. */
  start: number;
  end: number;
  /** The text inside the weight syntax. */
  coreStart: number;
  coreEnd: number;
  core: string;
  weight: Weight;
}

const PER_BRACE = 1.05;
const LIMIT = 10;
const NEUTRAL: Weight = { kind: 'brace', level: 0 };
const NUMBER_OPEN = /(?:^|[\s,{[(])(-?(?:\d+\.?\d*|\.\d+))::$/;
const PAIRS: Record<string, string> = { '{': '}', '[': ']' };

/** Whether the bracket at `open` is closed by the one at `close` (any of {[( and }]) count, as the prompt grammar does). */
function matches(text: string, open: number, close: number) {
  if (PAIRS[text[open]] !== text[close]) return false;
  let depth = 0;
  for (let i = open; i <= close; i++) {
    if ('{[('.includes(text[i])) depth++;
    else if ('}])'.includes(text[i]) && --depth === 0) return i === close;
  }
  return false;
}

/** Reads the weight written inside and directly around [start, end). */
function resolve(text: string, start: number, end: number): WeightTarget {
  let s = start, e = end, cs = start, ce = end, level = 0;
  const trim = () => {
    while (cs < ce && /\s/.test(text[cs])) cs++;
    while (ce > cs && /\s/.test(text[ce - 1])) ce--;
  };
  // Inside: the span itself is a weighted group.
  for (trim(); ce - cs >= 2 && matches(text, cs, ce - 1); trim()) { level += text[cs] === '{' ? 1 : -1; cs++; ce--; }
  if (!level) {
    const inner = /^(-?(?:\d+\.?\d*|\.\d+))::([\s\S]*)::$/.exec(text.slice(cs, ce));
    if (inner && !inner[2].includes('::')) {
      const at = cs + inner[1].length + 2;
      return { start: s, end: e, coreStart: at, coreEnd: ce - 2, core: inner[2], weight: { kind: 'number', value: Number(inner[1]) } };
    }
  }
  // Around: braces or a number group written right outside the span.
  for (;;) {
    let left = s - 1, right = e;
    while (left >= 0 && /\s/.test(text[left])) left--;
    while (right < text.length && /\s/.test(text[right])) right++;
    if (left < 0 || right >= text.length || !matches(text, left, right)) break;
    level += text[left] === '{' ? 1 : -1;
    s = left; e = right + 1;
  }
  if (!level) {
    const open = NUMBER_OPEN.exec(text.slice(0, s));
    if (open && text.startsWith('::', e)) {
      return { start: s - open[1].length - 2, end: e + 2, coreStart: cs, coreEnd: ce, core: text.slice(cs, ce), weight: { kind: 'number', value: Number(open[1]) } };
    }
  }
  return { start: s, end: e, coreStart: cs, coreEnd: ce, core: text.slice(cs, ce), weight: { kind: 'brace', level } };
}

/** A tag reads as prose when it is a phrase or a sentence: weighting it whole is rarely meant, so it asks for a selection. */
function isPhrase(core: string) {
  const words = core.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
  return /[\r\n]/.test(core) || core.length > 96 || words.length >= 5 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{6,}/u.test(core) || /[.!?。！？]$/.test(core);
}

/**
 * What a weight change would act on, for the selection [selStart, selEnd) in `text`: a selection is weighted as
 * selected (without surrounding blanks and commas); a caret picks the tag it is in (or the one it just left on the same
 * line), but not a phrase or sentence without weight syntax, which has to be selected. Null: nothing to weight.
 */
export function weightTarget(text: string, tokens: readonly WeightToken[], selStart: number, selEnd: number): WeightTarget | null {
  let s = Math.max(0, Math.min(selStart, selEnd, text.length)), e = Math.min(text.length, Math.max(selStart, selEnd));
  if (s < e) {
    while (s < e && /[\s,]/.test(text[s])) s++;
    while (e > s && /[\s,]/.test(text[e - 1])) e--;
    return s < e ? resolve(text, s, e) : null;
  }
  let token: WeightToken | undefined;
  for (const item of tokens) {
    if (item.start > s) break;
    if (item.kind !== 'separator') token = item;
  }
  if (!token || /[\r\n]/.test(text.slice(token.end, s))) return null;
  const target = resolve(text, token.start, token.end);
  return target.core && !(isNeutral(target.weight) && (token.kind === 'prose' || isPhrase(target.core))) ? target : null;
}

/** The strength a weight multiplies by. */
export const weightMultiplier = (weight: Weight) => weight.kind === 'number' ? weight.value : Math.pow(PER_BRACE, weight.level);

/** "×1.10", "×0.95", "×1.00". */
export const formatWeight = (weight: Weight) => `×${weightMultiplier(weight).toFixed(2)}`;

export const isNeutral = (weight: Weight) => weight.kind === 'brace' && weight.level === 0;

/** One step up (+1), down (-1) or back to neutral (0): a brace layer, or 0.05 of a written number. Null at the limit. */
export function stepWeight(weight: Weight, delta: -1 | 0 | 1): Weight | null {
  if (delta === 0) return isNeutral(weight) ? null : NEUTRAL;
  if (weight.kind === 'number') {
    const value = Math.round((weight.value + delta * 0.05) * 100) / 100;
    if (Math.abs(value) > LIMIT) return null;
    return value === 1 ? NEUTRAL : { kind: 'number', value };
  }
  const level = weight.level + delta;
  return Math.abs(level) > LIMIT ? null : { kind: 'brace', level };
}

/** The weight syntax around a core: [prefix, suffix]. */
function syntax(weight: Weight): [string, string] {
  if (weight.kind === 'number') return [`${String(weight.value)}::`, '::'];
  const n = Math.abs(weight.level);
  return weight.level >= 0 ? ['{'.repeat(n), '}'.repeat(n)] : ['['.repeat(n), ']'.repeat(n)];
}

/**
 * Rewrites only [target.start, target.end) with the new weight and maps the selection into the rewritten core (a
 * caret keeps its place in the word; a selection becomes the core, so the next step reads the same span).
 */
export function applyWeight(text: string, target: WeightTarget, weight: Weight, selStart: number, selEnd: number) {
  const [open, close] = syntax(weight);
  // Spaces and line breaks inside a weighted group belong to the manuscript, not the syntax.
  const left = text.slice(target.start, target.coreStart).replace(/\S/g, '');
  const right = text.slice(target.coreEnd, target.end).replace(/\S/g, '');
  const next = text.slice(0, target.start) + open + left + target.core + right + close + text.slice(target.end);
  const at = target.start + open.length + left.length;
  const place = (offset: number) => at + Math.max(0, Math.min(target.core.length, offset - target.coreStart));
  return { text: next, start: place(selStart), end: place(selEnd) };
}

// ── Tag reading for the history index (electron/library/history-tags.ts) ──────────────────────────────────────────

export interface WeightedTag {
  /** The bare tag text with all weight braces stripped. */
  core: string;
  /** Signed brace level: +n => n×"{}", -n => n×"[]", 0 => no weighting. */
  level: number;
  /** Raw original segment. */
  raw: string;
}

/** Split a prompt into comma-separated segments, keeping non-empty ones. */
export function splitPromptTags(prompt: string): string[] {
  return prompt.split(',').map(s => s.trim()).filter(s => s.length > 0);
}

/** Parse one segment into { core, level }. */
export function parseWeightedTag(raw: string): WeightedTag {
  let s = raw.trim();
  let level = 0;
  for (;;) {
    if (s.length >= 2 && s.startsWith('{') && s.endsWith('}')) { s = s.slice(1, -1).trim(); level += 1; }
    else if (s.length >= 2 && s.startsWith('[') && s.endsWith(']')) { s = s.slice(1, -1).trim(); level -= 1; }
    else break;
  }
  return { core: s, level, raw: raw.trim() };
}

import { tokenizePrompt } from '../prompt-reading';
import { applyWeight, formatWeight, isNeutral, stepWeight, weightMultiplier, weightTarget, type Weight, type WeightTarget } from '../prompt-weight';

export type PromptBlockKind = 'tag' | 'prose' | 'artist';

export interface PromptBlock {
  kind: PromptBlockKind;
  /** Exact UTF-16 [start, end) span in the raw prompt string, including any weight wrapper. */
  start: number;
  end: number;
  /** Raw slice raw.slice(start, end). */
  raw: string;
  /** Core text inside outer weight syntax (for prose, equal to raw). */
  core: string;
  coreStart: number;
  coreEnd: number;
  weight: Weight;
  target: WeightTarget;
  /** Multi-tag weighted scope (e.g. 1.2::red, blue::) or wildcard group ({a|b}). */
  isGroup: boolean;
  /** Clean artist name without `artist:` prefix when kind === 'artist' or tag is an artist tag. */
  artistName?: string;
}

const TAG_SYNTAX = /::|[{}\[\]<>|_]|\bartist:/i;
const CJK_PROSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{6,}/u;
const SENTENCE_END = /[.!?\u3002\uff01\uff1f]$/;
const SINGLE_ARTIST = /^artist:\s*([^,|{}[\]:<>]+)$/i;

/**
 * Split a non-separator token span at top-level (depth 0, outside brackets and `w::...::`) line breaks,
 * so `railway timetable\nTwo friends wait...` becomes two clean spans without touching `1.2::a,\nb::`.
 */
function splitAtTopLevelNewlines(raw: string, spanStart: number, spanEnd: number): Array<{ start: number; end: number }> {
  const slice = raw.slice(spanStart, spanEnd);
  if (!/[\r\n]/.test(slice)) return [{ start: spanStart, end: spanEnd }];

  const out: Array<{ start: number; end: number }> = [];
  const opensGroup = /(?:^|[\s,{[(])-?(?:\d+\.?\d*|\.\d+)$/;
  const opensNested = /(?:^|[,{[(]|::)\s*-?(?:\d+\.?\d*|\.\d+)$/;
  let lineStart = 0;
  let depth = 0;
  let groups = 0;

  const pushTrimmed = (from: number, to: number) => {
    while (from < to && /\s/.test(slice[from])) from++;
    while (to > from && /\s/.test(slice[to - 1])) to--;
    if (to > from) out.push({ start: spanStart + from, end: spanStart + to });
  };

  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (c === '\\' && i + 1 < slice.length) { i++; continue; }
    if (c === ':' && slice[i + 1] === ':') {
      const before = slice.slice(lineStart, i);
      if ((groups ? opensNested : opensGroup).test(before)) groups++;
      else if (groups) groups--;
      i++;
      continue;
    }
    if (!groups) {
      if (c === '{' || c === '[' || c === '(' || c === '<') depth++;
      else if (c === '}' || c === ']' || c === ')' || c === '>') depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && groups === 0 && (c === '\n' || c === '\r')) {
      pushTrimmed(lineStart, i);
      if (c === '\r' && slice[i + 1] === '\n') i++;
      lineStart = i + 1;
    }
  }
  pushTrimmed(lineStart, slice.length);
  return out.length ? out : [{ start: spanStart, end: spanEnd }];
}

function wordCount(text: string): number {
  return text.match(/\b[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*\b/gu)?.length ?? 0;
}

function looksLikeProseSpan(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || TAG_SYNTAX.test(trimmed)) return false;
  if (CJK_PROSE.test(trimmed)) return true;
  const words = wordCount(trimmed);
  if (words >= 6) return true;
  if (words >= 2 && SENTENCE_END.test(trimmed)) return true;
  if (/^[A-Z]/.test(trimmed) && words >= 4) return true;
  return false;
}

function canLeadIntoProse(lead: string, follower: string): boolean {
  const a = lead.trim(), b = follower.trim();
  if (!a || !b || TAG_SYNTAX.test(a) || SENTENCE_END.test(a)) return false;
  const words = wordCount(a);
  // Capitalized short clause followed by a lower-case continuation sentence, e.g. "At dusk, she waits..."
  return /^[A-Z][a-z]/.test(a) && words >= 2 && words <= 5 && /^[a-z]/.test(b) && looksLikeProseSpan(b);
}

function canContinueProse(prev: string, next: string): boolean {
  const a = prev.trim(), b = next.trim();
  if (!b || TAG_SYNTAX.test(b)) return false;
  if (looksLikeProseSpan(b)) return true;
  // Trailing short clause ending a sentence or continuing a non-terminated prose clause on the same line.
  const words = wordCount(b);
  if (!SENTENCE_END.test(a) && /^[a-z]/.test(b) && (words >= 2 || SENTENCE_END.test(b))) return true;
  return false;
}

/**
 * Parse a raw prompt into lossless visual blocks (`tag`, `artist`, `prose`) with exact UTF-16 spans.
 * View toggling never mutates `raw`; edits patch only the targeted span.
 */
export function parsePromptBlocks(raw: string, options: { extractArtists?: boolean } = {}): PromptBlock[] {
  if (!raw.trim()) return [];
  const tokens = tokenizePrompt(raw);
  const rawSpans: Array<{ start: number; end: number }> = [];
  for (const token of tokens) {
    if (token.kind === 'separator') continue;
    for (const piece of splitAtTopLevelNewlines(raw, token.start, token.end)) {
      rawSpans.push(piece);
    }
  }
  if (!rawSpans.length) return [];

  // Coalesce same-line natural-language sentence clauses separated by commas.
  const merged: Array<{ start: number; end: number; prose: boolean }> = [];
  for (let i = 0; i < rawSpans.length; i++) {
    const cur = rawSpans[i];
    const curText = raw.slice(cur.start, cur.end);
    let isProse = looksLikeProseSpan(curText);
    if (!isProse && i + 1 < rawSpans.length) {
      const gap = raw.slice(cur.end, rawSpans[i + 1].start);
      if (!/[\r\n]/.test(gap) && canLeadIntoProse(curText, raw.slice(rawSpans[i + 1].start, rawSpans[i + 1].end))) {
        isProse = true;
      }
    }
    const prev = merged[merged.length - 1];
    if (prev && prev.prose) {
      const gap = raw.slice(prev.end, cur.start);
      if (!/[\r\n]/.test(gap) && canContinueProse(raw.slice(prev.start, prev.end), curText)) {
        prev.end = cur.end;
        continue;
      }
    }
    merged.push({ start: cur.start, end: cur.end, prose: isProse });
  }

  return merged.map(({ start, end, prose }): PromptBlock => {
    const slice = raw.slice(start, end);
    const resolved = weightTarget(raw, [], start, end) ?? {
      start, end, coreStart: start, coreEnd: end, core: slice, weight: { kind: 'brace', level: 0 },
    };
    if (prose && isNeutral(resolved.weight)) {
      return {
        kind: 'prose',
        start,
        end,
        raw: slice,
        core: slice,
        coreStart: start,
        coreEnd: end,
        weight: resolved.weight,
        target: resolved,
        isGroup: false,
      };
    }
    const coreTrimmed = resolved.core.trim();
    const artistMatch = SINGLE_ARTIST.exec(coreTrimmed);
    const artistName = artistMatch ? artistMatch[1].trim() : undefined;
    const isGroup = !artistName && (/,|\|/.test(coreTrimmed) || /[\r\n]/.test(coreTrimmed));
    const kind: PromptBlockKind = options.extractArtists && artistName ? 'artist' : 'tag';
    return {
      kind,
      start,
      end,
      raw: slice,
      core: resolved.core,
      coreStart: resolved.coreStart,
      coreEnd: resolved.coreEnd,
      weight: resolved.weight,
      target: resolved,
      isGroup,
      artistName,
    };
  });
}

/** Format a weight compactly for a tag chip badge, e.g. "1.10×" or "0.85×" (empty string when 1×). */
export function compactWeightBadge(weight: Weight): string {
  if (isNeutral(weight)) return '';
  return `${weightMultiplier(weight).toFixed(2)}×`;
}

export { formatWeight, isNeutral, weightMultiplier };

/** Step a block's weight by +1, -1, or 0 (reset to 1×), preserving brace vs `w::...::` syntax. */
export function stepPromptBlockWeight(raw: string, block: PromptBlock, delta: -1 | 0 | 1): string | null {
  const next = stepWeight(block.weight, delta);
  if (!next) return null;
  return applyWeight(raw, block.target, next, block.coreStart, block.coreEnd).text;
}

/** Write an explicit numeric multiplier `w::core::` (or bare `core` at 1×) onto a block's exact span. */
export function setPromptBlockMultiplier(raw: string, block: PromptBlock, multiplier: number): string {
  const clean = Math.round(multiplier * 100) / 100;
  if (!Number.isFinite(clean)) return raw;
  const core = block.core.trim();
  const replacement = clean === 1 ? core : `${Number(clean.toFixed(4))}::${core}::`;
  return raw.slice(0, block.start) + replacement + raw.slice(block.end);
}

/** Remove block at `index` while keeping surrounding line breaks and neighbor formatting intact. */
export function removePromptBlock(raw: string, blocks: readonly PromptBlock[], index: number): string {
  const block = blocks[index];
  if (!block) return raw;
  if (blocks.length === 1) return '';

  const prev = index > 0 ? blocks[index - 1] : null;
  const next = index + 1 < blocks.length ? blocks[index + 1] : null;

  if (next) {
    const gapAfter = raw.slice(block.end, next.start);
    if (!/[\r\n]/.test(gapAfter)) {
      return raw.slice(0, block.start) + raw.slice(next.start);
    }
    if (prev) {
      const gapBefore = raw.slice(prev.end, block.start);
      if (!/[\r\n]/.test(gapBefore)) {
        // Keep a trailing comma before newline only if there wasn't one after `block`; strip the inline `, block`.
        return raw.slice(0, prev.end) + raw.slice(block.end);
      }
    }
    // Block sits on its own line before `next`: drop from block.start through one line break before next.start.
    const lineBreak = /^\s*,?\s*\r?\n/.exec(gapAfter);
    const cutEnd = lineBreak ? block.end + lineBreak[0].length : next.start;
    return raw.slice(0, block.start) + raw.slice(cutEnd);
  }

  // Last block (`next === null`)
  if (prev) {
    const gapBefore = raw.slice(prev.end, block.start);
    if (!/[\r\n]/.test(gapBefore)) {
      return raw.slice(0, prev.end) + raw.slice(block.end).replace(/^[ \t]*,?[ \t]*/, '');
    }
    return raw.slice(0, prev.end) + gapBefore.replace(/,?[ \t]*\r?\n[ \t]*$/, '') + raw.slice(block.end);
  }
  return '';
}

/** Edit a block's text in place: keeps outer weight syntax unless the user explicitly typed weight/comma syntax. */
export function editPromptBlockText(raw: string, blocks: readonly PromptBlock[], index: number, draft: string): string {
  const block = blocks[index];
  if (!block) return raw;
  const trimmed = draft.trim();
  if (!trimmed) return removePromptBlock(raw, blocks, index);

  if (block.kind === 'prose') {
    return raw.slice(0, block.start) + trimmed + raw.slice(block.end);
  }

  // If the user typed explicit weight syntax or multiple comma-separated tags, replace the whole block span.
  const hasExplicitSyntax = /^[{\[]/.test(trimmed) || /^-?(?:\d+\.?\d*|\.\d+)::/.test(trimmed) || trimmed.includes(',');
  if (hasExplicitSyntax) {
    return raw.slice(0, block.start) + trimmed + raw.slice(block.end);
  }
  const core = block.kind === 'artist' && !/^artist:/i.test(trimmed) ? `artist:${trimmed}` : trimmed;
  return raw.slice(0, block.coreStart) + core + raw.slice(block.coreEnd);
}

/** Reorder `fromIndex` to `toIndex` (target slot index in `blocks`) without disturbing unrelated lines. */
export function movePromptBlock(raw: string, blocks: readonly PromptBlock[], fromIndex: number, toIndex: number): string {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= blocks.length || toIndex >= blocks.length) {
    return raw;
  }
  const movedRaw = blocks[fromIndex].raw;
  const movedKind = blocks[fromIndex].kind;
  const insertAfter = fromIndex < toIndex;

  // Map target anchor offset through the deletion of `fromIndex`.
  const withoutMoved = removePromptBlock(raw, blocks, fromIndex);
  const remaining = parsePromptBlocks(withoutMoved);
  const anchorIndex = insertAfter ? toIndex - 1 : toIndex;
  if (!remaining.length) return movedRaw;
  const clamped = Math.max(0, Math.min(remaining.length - 1, anchorIndex));
  const anchor = remaining[clamped];

  const sep = movedKind === 'prose' || anchor.kind === 'prose' ? '\n' : ', ';
  if (insertAfter) {
    return withoutMoved.slice(0, anchor.end) + sep + movedRaw + withoutMoved.slice(anchor.end);
  }
  return withoutMoved.slice(0, anchor.start) + movedRaw + sep + withoutMoved.slice(anchor.start);
}

/** Append a new tag (or prose sentence) cleanly to the end of `raw`. */
export function appendPromptEntry(raw: string, entry: string, options: { asProse?: boolean } = {}): string {
  const clean = options.asProse ? entry.trim() : entry.trim().replace(/^[,\s]+|[,\s]+$/g, '');
  if (!clean) return raw;
  if (!raw.trim()) return clean;

  const trimmedEnd = raw.replace(/[ \t]+$/, '');
  if (options.asProse) {
    const sep = /[\r\n]$/.test(trimmedEnd) ? '' : '\n';
    return `${trimmedEnd}${sep}${clean}`;
  }

  const blocks = parsePromptBlocks(trimmedEnd);
  const last = blocks[blocks.length - 1];
  // When appending a tag to a prompt that ends with trailing prose block(s) after earlier tags,
  // insert right after the last non-prose tag so tags stay grouped together above the prose paragraph.
  if (last?.kind === 'prose') {
    let lastTagIdx = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind !== 'prose') { lastTagIdx = i; break; }
    }
    if (lastTagIdx >= 0) {
      const anchor = blocks[lastTagIdx];
      return `${trimmedEnd.slice(0, anchor.end)}, ${clean}${trimmedEnd.slice(anchor.end)}`;
    }
    return `${trimmedEnd}\n${clean}`;
  }
  if (/[\r\n]$/.test(trimmedEnd)) return `${trimmedEnd}${clean}`;
  if (trimmedEnd.endsWith(',')) return `${trimmedEnd} ${clean}`;
  return `${trimmedEnd}, ${clean}`;
}

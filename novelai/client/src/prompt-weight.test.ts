import { describe, expect, it } from 'vitest';
import { tokenizePrompt } from './prompt-reading';
import { applyWeight, formatWeight, parseWeightedTag, splitPromptTags, stepWeight, weightTarget } from './prompt-weight';

const target = (text: string, start: number, end = start) => weightTarget(text, tokenizePrompt(text), start, end);
/** One step at a selection marked with | (caret) or [..] (selection) in the text; returns the result with its selection marked the same way. */
function step(marked: string, delta: -1 | 0 | 1) {
  const caret = marked.indexOf('|');
  const text = marked.replace(/[|‹›]/g, '');
  const start = caret >= 0 ? caret : marked.indexOf('‹'), end = caret >= 0 ? caret : marked.indexOf('›') - 1;
  const found = weightTarget(text, tokenizePrompt(text), start, end);
  const weight = found && stepWeight(found.weight, delta);
  if (!found || !weight) return null;
  const next = applyWeight(text, found, weight, start, end);
  const mark = next.start === next.end ? [`${next.text.slice(0, next.start)}|`] : [`${next.text.slice(0, next.start)}‹`, `${next.text.slice(next.start, next.end)}›`];
  return mark.join('') + next.text.slice(next.end);
}

describe('weightTarget: what the caret or the selection weights', () => {
  it('picks the tag under the caret with the braces written around it', () => {
    expect(target('1girl, {{smile}}, solo', 11)).toMatchObject({ start: 7, end: 16, core: 'smile', weight: { kind: 'brace', level: 2 } });
    expect(target('[blush]', 3)).toMatchObject({ core: 'blush', weight: { kind: 'brace', level: -1 } });
    expect(target('1.2::artist:foo::, b', 6)).toMatchObject({ start: 0, end: 17, core: 'artist:foo', weight: { kind: 'number', value: 1.2 } });
  });

  it('takes the tag just left on the same line, never one across a line break', () => {
    expect(target('smile, ', 7)?.core).toBe('smile');
    expect(target('smile,\n', 7)).toBeNull();
    expect(target('short\nsecond line', 7)).toBeNull();
  });

  it('asks for a selection in prose instead of weighting a whole sentence', () => {
    const prose = 'a girl stands in the rain at night';
    expect(target(prose, 3)).toBeNull();
    expect(target('雨の中で少女が立っている', 3)).toBeNull();
    expect(target(`tag, ${prose}`, 1)?.core).toBe('tag');
    // A phrase the writer already weighted is one unit.
    expect(target(`{${prose}}`, 5)?.core).toBe(prose);
  });

  it('weights a selection as selected, growing over braces or a number group right around it', () => {
    expect(target('a, {smile}, b', 4, 9)).toMatchObject({ start: 3, end: 10, weight: { level: 1 } });
    expect(target('a, 0.8::smile::, b', 8, 13)).toMatchObject({ start: 3, end: 15, core: 'smile', weight: { kind: 'number', value: 0.8 } });
    expect(target('a,  , b', 1, 4)).toBeNull();
    // Two neighbouring groups are not one group.
    expect(target('{a}, {b}', 0, 8)).toMatchObject({ start: 0, end: 8, core: '{a}, {b}', weight: { level: 0 } });
  });
});

describe('applyWeight: only the target span changes', () => {
  it('steps braces up and down, back to the bare word at neutral', () => {
    expect(step('1girl, smi|le, solo', 1)).toBe('1girl, {smi|le}, solo');
    expect(step('{{smi|le}}', -1)).toBe('{smi|le}');
    expect(step('{smi|le}', -1)).toBe('smi|le');
    expect(step('smi|le', -1)).toBe('[smi|le]');
    expect(step('{{{smi|le}}}', 0)).toBe('smi|le');
    expect(step('smi|le', 0)).toBeNull();
  });

  it('steps a written number by 0.05 and drops the syntax at 1', () => {
    expect(step('1.2::smi|le::', 1)).toBe('1.25::smi|le::');
    expect(step('0.95::smi|le::', 1)).toBe('smi|le');
  });

  it('keeps every line break, blank line and space outside the span', () => {
    const before = '  best quality,\n\n\tA girl walks in the rain at night,\r\n  smile|  ,\n';
    expect(step(before, 1)).toBe('  best quality,\n\n\tA girl walks in the rain at night,\r\n  {smile|}  ,\n');
  });

  it('weights a selected word in prose and keeps it selected for the next step', () => {
    const once = step('A girl ‹walks› in the rain at night.', 1)!;
    expect(once).toBe('A girl {‹walks›} in the rain at night.');
    expect(step(once, 1)).toBe('A girl {{‹walks›}} in the rain at night.');
    expect(step('‹ smile, ›', 1)).toBe(' {‹smile›}, ');
  });

  it('keeps whitespace inside braced groups, including on a second step after a selection', () => {
    const first = step('tag, {\n  ‹rain›\t}, end', 1)!;
    expect(first).toBe('tag, {{\n  ‹rain›\t}}, end');
    expect(step(first, 0)).toBe('tag, \n  ‹rain›\t, end');
  });

  it('replaces one marked phrase in a 2,000+ character manuscript byte-for-byte', () => {
    const head = 'The stars above the shore shine brightly.\n\n'.repeat(60);
    const tail = '  in the deep blue sky,   soft focus, \n';
    expect(step(head + 'A ‹small cloud›' + tail, 1)).toBe(head + 'A {‹small cloud›}' + tail);
  });

  it('stops at the limit', () => {
    expect(stepWeight({ kind: 'brace', level: 10 }, 1)).toBeNull();
    expect(formatWeight({ kind: 'brace', level: 2 })).toBe('×1.10');
    expect(formatWeight({ kind: 'number', value: 0.8 })).toBe('×0.80');
  });
});

describe('history tag reading', () => {
  it('splits and peels braces as before', () => {
    expect(splitPromptTags('1girl, , blue eyes,  ')).toEqual(['1girl', 'blue eyes']);
    expect(parseWeightedTag('{{smile}}')).toMatchObject({ core: 'smile', level: 2 });
    expect(parseWeightedTag('[blush]')).toMatchObject({ core: 'blush', level: -1 });
  });
});

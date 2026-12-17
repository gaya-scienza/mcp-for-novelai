import { describe, expect, it } from 'vitest';
import { tokenizePrompt } from './prompt-reading';
import { promptDiff } from './canvas/draft-model';

const join = (tokens: readonly { text: string }[]) => tokens.map(token => token.text).join('');
const content = (raw: string) => tokenizePrompt(raw).filter(token => token.kind !== 'separator');

const groups = [
  '{soft, [blue, (dim, light)]}', '[a, b]', '(x, y)',
  '1.25::red, blue::', '-.75::rain, mist::', '2::a, 1.5::b, b::, c::',
  '0.5::-1::p, q::, r::', 'n 0.8::p, q::', '1.2::year 2020::', '1.2::artist:1000::', 'artist:1000',
  '{a,b|c}', '[x,y|z]', '${a,b}', '<lora:星🌠,1.0>', '<choice:1::{,]> ',
  String.raw`red\, blue`, String.raw`a\\\,b`, '星，空、雲',
];

describe('lossless prompt reading', () => {
  it.each(groups)('keeps %s intact between top-level commas', group => {
    const raw = `lead, ${group}, end`;
    expect(content(raw).map(token => token.text)).toEqual(['lead', group.trim(), 'end']);
    expect(join(tokenizePrompt(raw))).toBe(raw);
  });

  it('respects backslash pairs and does not let masked syntax alter group depth', () => {
    const raw = String.raw`a\\,b\,c,<x,2::{>,d\\\\,end`;
    expect(content(raw).map(token => token.text)).toEqual([String.raw`a\\`, String.raw`b\,c`, '<x,2::{>', String.raw`d\\\\`, 'end']);
  });

  it.each(['{open, tail', '1.25::open, tail', '(-.5::red, blue::, tail', '[a, b, c'])('leaves an unfinished %s open to the end', group => {
    expect(content(`x, ${group}`).map(token => token.text)).toEqual(['x', group]);
  });

  it.each(['', ' ', '\t\r\n', ',,   ,', 'a, , b,,  c ,\r\n,', ' ,🌌  ,\r\n <x,🪽> ,\t雲 ,   ',
    '\u00a0a\u3000, e\u0301\n\r, <unterminated, next', 'a}, ]b, )c, ,\n\t', groups.join(',\r\n\t')])('covers every UTF-16 code unit exactly once: %j', raw => {
    const tokens = tokenizePrompt(raw);
    expect(join(tokens)).toBe(raw);
    let cursor = 0;
    for (const token of tokens) {
      expect(token.start).toBe(cursor);
      expect(token.end).toBeGreaterThan(token.start);
      expect(token.text).toBe(raw.slice(token.start, token.end));
      cursor = token.end;
    }
    expect(cursor).toBe(raw.length);
  });

  it('reads mixed prose and tags without normalizing punctuation, spaces or line breaks', () => {
    const raw = ' 1girl,,\n A distant train crosses the valley,\r\n淅淅沥沥的雨落在玻璃上。, blue_eyes,\tShe waits.  ';
    expect(content(raw).map(({ kind, text }) => [kind, text])).toEqual([
      ['tag', '1girl'], ['prose', 'A distant train crosses the valley'], ['prose', '淅淅沥沥的雨落在玻璃上。'], ['tag', 'blue_eyes'], ['prose', 'She waits.'],
    ]);
    expect(join(tokenizePrompt(raw))).toBe(raw);
  });

  it.each(['soft sunset', 'a small train at dusk', 'solo!', '青空', 'artist:one two three four five six', 'ARTIST:山水间的风吹过。',
    'a blue_rose lies on the floor.', '{the wind begins to blow.}', '1.2::the bird is high in the sky::', '[a small boat at the pier]',
    '(a small boat at the pier)', '<the bird, is in the sky now>', '${a bird in a clear sky}', 'dark|a bird in a clear sky'])('keeps explicit syntax and short fragments in mono: %s', text => {
    expect(content(text).map(token => token.kind)).toEqual(['tag']);
  });

  it.each(['a small train at blue dusk', 'Who knows?', 'She smiles!', 'They’re looking.', '秋風がそっと窓辺を揺らす', '雨落下。', '푸른 하늘에 구름이 흐른다.'])('recognizes a narrative: %s', text => {
    expect(content(text).map(token => token.kind)).toEqual(['prose']);
  });
});

describe('lossless prompt review', () => {
  it('marks whole groups and keeps interior matches without dropping any source text', () => {
    const before = ' 🪶, 1.2::red, blue::, (fog, rain), She smiles!,\r\n{old, tags},,tail  ';
    const after = ' 🪶, 1.2::red, green::, (fog, rain), She smiles!,\r\n{new, tags},,tail  ';
    const diff = promptDiff(before, after);
    expect(join(diff.before)).toBe(before);
    expect(join(diff.after)).toBe(after);
    expect(diff.before.filter(part => part.op === 'del').map(part => part.text)).toEqual(['1.2::red, blue::', '{old, tags}']);
    expect(diff.after.filter(part => part.op === 'ins').map(part => part.text)).toEqual(['1.2::red, green::', '{new, tags}']);
    expect(diff.after).toContainEqual(expect.objectContaining({ kind: 'prose', text: 'She smiles!', op: 'same' }));
  });

  it.each([['', 'x'], ['a,', ''], ['', ''], ['  a,,b, ', 'a,\tb,'], ['a, b, a, b', 'b, a, b, a'], ['one, two', 'one, two']])('retains both sides %j → %j', (before, after) => {
    const diff = promptDiff(before, after);
    expect(join(diff.before)).toBe(before);
    expect(join(diff.after)).toBe(after);
    expect(join(diff.before.filter(token => token.op === 'same'))).toBe(join(diff.after.filter(token => token.op === 'same')));
  });

  it('compares literal separators, not an invented comma and space', () => {
    const diff = promptDiff('a,, \nb', 'a,\tb');
    expect(diff.before.filter(part => part.op === 'del').map(part => part.text)).toEqual([',, \n']);
    expect(diff.after.filter(part => part.op === 'ins').map(part => part.text)).toEqual([',\t']);
  });

  it('trims long common ends first and still aligns the changed middle', () => {
    const edge = 'same, '.repeat(3000);
    const diff = promptDiff(`${edge}old, anchor, old, ${edge}`, `${edge}new, anchor, new, ${edge}`);
    expect(diff.before.filter(part => part.op === 'del').map(part => part.text)).toEqual(['old', 'old']);
    expect(diff.after.filter(part => part.op === 'ins').map(part => part.text)).toEqual(['new', 'new']);
  });

  it('bounds the quadratic table and marks only the unmatched region on very large replacements', () => {
    const before = `head, ${'old, '.repeat(5000)}tail`, after = `head, ${'new, '.repeat(5000)}tail`;
    const diff = promptDiff(before, after);
    expect(join(diff.before)).toBe(before);
    expect(join(diff.after)).toBe(after);
    for (const parts of [diff.before, diff.after]) expect(parts.filter(part => part.op === 'same').map(part => part.text)).toEqual(['head', ', ', ', ', 'tail']);
  });
});

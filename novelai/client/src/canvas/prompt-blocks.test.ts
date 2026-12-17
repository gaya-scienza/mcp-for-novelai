import { describe, expect, it } from 'vitest';
import {
  appendPromptEntry,
  compactWeightBadge,
  editPromptBlockText,
  movePromptBlock,
  parsePromptBlocks,
  removePromptBlock,
  setPromptBlockMultiplier,
  stepPromptBlockWeight,
} from './prompt-blocks';

describe('parsePromptBlocks: lossless span segmentation for tags, artists and prose', () => {
  it('separates discrete Danbooru tags from natural-language sentences across newlines and inline commas', () => {
    const raw =
      '2girls, winter, {{snowfall}}, small train station, warm lamplight, railway timetable\n' +
      'Two friends wait for the last train. Snow gathers on their coats, catching the soft orange glow.';
    const blocks = parsePromptBlocks(raw);
    expect(blocks.map(b => [b.kind, b.core, compactWeightBadge(b.weight)])).toEqual([
      ['tag', '2girls', ''],
      ['tag', 'winter', ''],
      ['tag', 'snowfall', '1.10×'],
      ['tag', 'small train station', ''],
      ['tag', 'warm lamplight', ''],
      ['tag', 'railway timetable', ''],
      ['prose', 'Two friends wait for the last train. Snow gathers on their coats, catching the soft orange glow.', ''],
    ]);
    // Every block's span slices back to its exact raw substring.
    for (const b of blocks) expect(raw.slice(b.start, b.end)).toBe(b.raw);
  });

  it('coalesces capitalized introductory clauses into a following sentence without eating adjacent tags', () => {
    const raw = '1girl, silver hair, At dusk, she waits quietly on the snowy platform, holding a ticket.';
    const blocks = parsePromptBlocks(raw);
    expect(blocks.map(b => [b.kind, b.core])).toEqual([
      ['tag', '1girl'],
      ['tag', 'silver hair'],
      ['prose', 'At dusk, she waits quietly on the snowy platform, holding a ticket.'],
    ]);
  });

  it('extracts standalone artists in Style mode while keeping multi-tag weighted groups whole', () => {
    const raw = '1.2::artist:ciloranko::, 0.85::artist:ask (askzy)::, artist:dino, 1.15::soft watercolor, fine linework::, muted winter palette';
    const blocks = parsePromptBlocks(raw, { extractArtists: true });
    expect(blocks.map(b => ({ kind: b.kind, artist: b.artistName, core: b.core, group: b.isGroup, badge: compactWeightBadge(b.weight) }))).toEqual([
      { kind: 'artist', artist: 'ciloranko', core: 'artist:ciloranko', group: false, badge: '1.20×' },
      { kind: 'artist', artist: 'ask (askzy)', core: 'artist:ask (askzy)', group: false, badge: '0.85×' },
      { kind: 'artist', artist: 'dino', core: 'artist:dino', group: false, badge: '' },
      { kind: 'tag', artist: undefined, core: 'soft watercolor, fine linework', group: true, badge: '1.15×' },
      { kind: 'tag', artist: undefined, core: 'muted winter palette', group: false, badge: '' },
    ]);
  });

  it('preserves surrogate pairs (emoji), escaped commas, CRLF and unclosed syntax without data loss', () => {
    const raw = '🎐,  {{snowfall}},,\r\n1.2::red, blue::, red\\, scarf, {unclosed';
    const blocks = parsePromptBlocks(raw);
    expect(blocks.map(b => b.raw)).toEqual([
      '🎐',
      '{{snowfall}}',
      '1.2::red, blue::',
      'red\\, scarf',
      '{unclosed',
    ]);
    // Step weight on `{{snowfall}}` patches ONLY that span; double commas and CRLF stay untouched.
    const stepped = stepPromptBlockWeight(raw, blocks[1], 1)!;
    expect(stepped).toBe('🎐,  {{{snowfall}}},,\r\n1.2::red, blue::, red\\, scarf, {unclosed');
  });
});

describe('span-patching edits: remove, weight, edit, reorder, append', () => {
  it('removes first, middle, end-of-line and last blocks cleanly', () => {
    const sample = '1girl, silver hair, white scarf\nShe smiles softly.';
    const blocks = parsePromptBlocks(sample);
    expect(removePromptBlock(sample, blocks, 0)).toBe('silver hair, white scarf\nShe smiles softly.');
    expect(removePromptBlock(sample, blocks, 1)).toBe('1girl, white scarf\nShe smiles softly.');
    expect(removePromptBlock(sample, blocks, 2)).toBe('1girl, silver hair\nShe smiles softly.');
    expect(removePromptBlock(sample, blocks, 3)).toBe('1girl, silver hair, white scarf');
  });

  it('updates artist multiplier and edits core text while keeping outer weight wrapper', () => {
    const style = '1.2::artist:alpha::, {{soft lighting}}';
    let blocks = parsePromptBlocks(style, { extractArtists: true });
    const tuned = setPromptBlockMultiplier(style, blocks[0], 0.95);
    expect(tuned).toBe('0.95::artist:alpha::, {{soft lighting}}');

    blocks = parsePromptBlocks(tuned, { extractArtists: true });
    const neutralArtist = setPromptBlockMultiplier(tuned, blocks[0], 1);
    expect(neutralArtist).toBe('artist:alpha, {{soft lighting}}');

    blocks = parsePromptBlocks(neutralArtist, { extractArtists: true });
    const renamed = editPromptBlockText(neutralArtist, blocks, 1, 'warm lighting');
    expect(renamed).toBe('artist:alpha, {{warm lighting}}');
  });

  it('reorders tags forward and backward and appends tags or prose cleanly', () => {
    const raw = '1girl, silver hair, blue eyes, smile';
    const blocks = parsePromptBlocks(raw);
    expect(movePromptBlock(raw, blocks, 0, 2)).toBe('silver hair, blue eyes, 1girl, smile');
    expect(movePromptBlock(raw, blocks, 3, 1)).toBe('1girl, smile, silver hair, blue eyes');

    const withTag = appendPromptEntry(raw, 'blush');
    expect(withTag).toBe('1girl, silver hair, blue eyes, smile, blush');
    const withProse = appendPromptEntry(withTag, 'She gazes out the train window.', { asProse: true });
    expect(withProse).toBe('1girl, silver hair, blue eyes, smile, blush\nShe gazes out the train window.');
    // Appending a new tag keeps tags grouped cleanly above the trailing prose sentence!
    expect(appendPromptEntry(withProse, 'snowfall')).toBe(
      '1girl, silver hair, blue eyes, smile, blush, snowfall\nShe gazes out the train window.',
    );
    // When the prompt has ONLY prose and no prior tags, a new tag starts on a new line after it.
    expect(appendPromptEntry('She gazes out the train window.', 'snowfall')).toBe(
      'She gazes out the train window.\nsnowfall',
    );
  });
});

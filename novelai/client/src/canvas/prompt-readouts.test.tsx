import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssetItem } from '../asset-library/types';
import { planHistoryParameters } from '../history-parameters';
import { ImageDetail } from '../library/ImageDetail';
import { reportFields } from '../library/image-meta';
import { DEFAULT_PARAMS, type HistoryItem } from '../types';
import { PromptReadout } from '../ui/PromptReadout';
import { uiText, type UiText } from '../ui/i18n';
import { DiffCard } from './DraftReview';
import { reviewRows } from './draft-model';
import { HistoryParametersContent } from './HistoryParametersDialog';
import { MetadataPrompts } from './MetadataReader';

// Capture the copy callbacks as rendered, without a DOM or access to the system clipboard.
const copies = vi.hoisted(() => [] as Array<() => void>);
vi.mock('../ui/components/Button', async importOriginal => {
  const actual = await importOriginal<typeof import('../ui/components/Button')>();
  return { ...actual, IconButton(props: Parameters<typeof actual.IconButton>[0]) {
    if (props.icon === 'copy') copies.push(() => props.onClick!({} as never));
    return <actual.IconButton {...props} />;
  } };
});
vi.mock('../ui/components/Toast', async importOriginal => ({ ...await importOriginal<typeof import('../ui/components/Toast')>(), showToast: vi.fn() }));

afterEach(() => { copies.length = 0; vi.unstubAllGlobals(); });

const prompts = { stylePrompt: '1.2::artist:1000::', positivePrompt: '  🌿,,\r\nRain falls on the empty road,  <x,y>\t', negativePrompt: ' [blur, mist],\nwatermark ' };
const caption = { prompt: 'green_eyes, She smiles!', negativePrompt: '  青い瞳に雨が映る。, {a,b} ', x: .25, y: .75, useCoords: true };
const all = [...Object.values(prompts), caption.prompt, caption.negativePrompt];
const readout = (raw: string) => renderToStaticMarkup(<PromptReadout raw={raw} />);
const t: UiText = (key, params) => uiText('en', key, params);
const now = '2026-09-17T04:00:00Z';
const item: HistoryItem = {
  id: 'fixture', filePath: 'fixture.png', fileUrl: 'fixture://image', model: DEFAULT_PARAMS.model, width: 832, height: 1216, date: now, createdAt: now,
  actualSeed: 42, params: { ...DEFAULT_PARAMS, ...prompts }, characterSnapshot: { version: 1, captions: [caption] },
};

describe('read-only prompt surfaces', () => {
  it('renders only inline spans with escaped literal text and both typefaces', () => {
    const raw = `${prompts.positivePrompt}<img onerror=x>, A & B`;
    const html = readout(raw);
    expect(html.replace(/<\/?span[^>]*>/g, '')).toBe(renderToStaticMarkup(<>{raw}</>));
    expect(html).toContain('ui-prompt-readout__tag');
    expect(html).toContain('ui-prompt-readout__prose');
  });

  it('renders and copies each original gallery prompt including both character directions', () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const history = { id: item.id, kind: 'history', revision: 1, archived: false, name: 'fixture', createdAt: now, updatedAt: now, payload: item } as AssetItem;
    const html = renderToStaticMarkup(<ImageDetail api={{ assetLibrary: vi.fn() }} detail={{ item: history, assets: [], links: [] }}
      batches={new Map()} projects={[]} collections={[]} tab="prompt" onTab={vi.fn()} reuseEntries={[]} collectEntries={[]} collected={false}
      onExport={vi.fn()} onDelete={vi.fn()} onOpenQueue={vi.fn()} />);
    for (const raw of all) expect(html).toContain(readout(raw));
    copies.forEach(copy => copy());
    expect(writeText.mock.calls.map(([raw]) => raw)).toEqual([prompts.stylePrompt, prompts.positivePrompt, caption.prompt, caption.negativePrompt, prompts.negativePrompt]);
  });

  it('reads both saved and applied prompt columns, plus both character prompts, without changing the plan', () => {
    const plan = planHistoryParameters(item, DEFAULT_PARAMS, []);
    const before = structuredClone(plan);
    const html = renderToStaticMarkup(<HistoryParametersContent item={item} plan={plan} lang="en" t={t} characters={0} vibes={0} references={0} source={false} mask={false} />);
    for (const raw of Object.values(prompts)) expect(html.split(readout(raw))).toHaveLength(3);
    for (const raw of [caption.prompt, caption.negativePrompt]) expect(html).toContain(readout(raw));
    expect(html).toContain('<td class="hp-adjusted"><pre class="ui-mono">fixed</pre>');
    expect(plan).toEqual(before);
  });

  it('keeps metadata character prompts separate and includes negative-only characters', () => {
    const fields = reportFields({ kind: 'novelai', software: '', imported: prompts, characterCaptions: [caption, { ...caption, prompt: '', negativePrompt: 'only negative' }], entries: [], rawMetadata: {}, rawText: '', warnings: [] });
    const html = renderToStaticMarkup(<MetadataPrompts fields={fields} />);
    for (const raw of [...all, 'only negative']) expect(html).toContain(readout(raw));
  });

  it('aligns both character directions by slot and retains positions and literal group punctuation', () => {
    const changes = [{ field: 'charCaptions', before: [caption], after: [{ ...caption, negativePrompt: '  青い瞳に雨が映る。, {c,d} ' }, { ...caption, prompt: 'second', negativePrompt: 'added' }] }];
    const [row] = reviewRows({ draftId: 'fixture', baseRevision: 0, kind: 'edit', changes });
    const html = renderToStaticMarkup(<DiffCard row={row} language="en-US" />);
    expect(html).toContain('data-op="del">{a,b}</span>');
    expect(html).toContain('data-op="ins">{c,d}</span>');
    expect(html).toContain('data-op="ins">added</span>');
    expect(html).toContain('ui-prompt-readout__prose" data-op="same">She smiles!</span>');
    expect(html).toContain('0.25, 0.75');
    expect(html.replace(/<[^>]*>/g, '')).toContain(caption.negativePrompt);
  });

  it('never reconstructs punctuation when showing edited manuscript text', () => {
    const before = '  one,,\r\nTwo words!  ', after = '  one,,\r\nThree words!  ';
    const [row] = reviewRows({ draftId: 'fixture', baseRevision: 0, kind: 'edit', changes: [{ field: 'params.positivePrompt', before, after }] });
    const html = renderToStaticMarkup(<DiffCard row={row} language="en-US" />);
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).toContain(before);
    expect(text).toContain(after);
  });
});

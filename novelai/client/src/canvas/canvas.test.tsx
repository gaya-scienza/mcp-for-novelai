import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// SSR reads a zustand store's initial state; select from the live state instead (as the other SSR tests do).
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
  return { ...actual, useAppStore: Object.assign(select, store) };
});
vi.mock('./prompt-view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompt-view')>();
  const wrap = <TState, S extends { getState(): TState }>(store: S) => {
    const select = <T,>(selector?: (state: TState) => T) => selector ? selector(store.getState()) : store.getState();
    return Object.assign(select, store);
  };
  return {
    ...actual,
    usePromptView: wrap(actual.usePromptView),
    useActiveProofCandidate: wrap(actual.useActiveProofCandidate),
  };
});

vi.mock('./Stage', () => ({ Stage: () => <main data-testid="plate" /> }));
import { useAppStore } from '../store';
import { CanvasPage } from './CanvasPage';
import { DEFAULT_PARAMS } from '../types';
import { uiText } from '../ui/i18n';
import * as monitor from '../workspace/queue-monitor';
import { setWorkspaceRuntime } from '../workspace/runtime';
import type { WorkspaceController, WorkspaceView } from '../workspace/controller';
import { InpaintSettings, useInpaintBlock } from './sections/inpaint';
import { ModelSection, PromptSection, StyleSection } from './sections/prompt';
import { ParamsSection, ParamStrip } from './sections/params';
import { I2ISettings, SourceControl } from './sections/source';
import { Section } from './controls';
import { CharactersSection } from './sections/characters';
import { ReferencesSection } from './sections/references';
import { DirectorSettings, EnhanceSettings, UpscaleSettings, fitSizeWithinPixels } from './sections/post';
import { DraftLayer, valueText } from './DraftReview';
import { costText } from './GenerateBar';
import { draftGroup, elide, promptDiff, reviewRows } from './draft-model';
import { usePromptView } from './prompt-view';
import { useActiveProofCandidate } from './ProofCherryPick';

const en = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => uiText('en', key, params);
const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const source = { filePath: 'fixture.png', fileUrl: 'local-media://fixture.png', width: 1216, height: 832 };

beforeEach(() => {
  vi.stubGlobal('window', { naiDesktop: { setSetting: vi.fn().mockResolvedValue(undefined) } });
  usePromptView.setState({ mode: 'blocks', gloss: true });
  useActiveProofCandidate.setState(null);
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    settings: { language: 'en-US', autoComplete: false, lockNegativePrompt: true, lockStylePrompt: true } as never,
    params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-4-5-full', positivePrompt: 'base composition', negativePrompt: 'base negative', stylePrompt: 'base style', seedMode: 'fixed', seed: 111 },
    inpaintModel: 'nai-diffusion-4-5-full-inpainting',
    inpaintRecipe: { ...DEFAULT_PARAMS, model: 'nai-diffusion-4-5-full', positivePrompt: 'small silver brooch', negativePrompt: 'oversized badge', stylePrompt: 'local shading', seedMode: 'fixed', seed: 222 },
    inpaintPositivePrompt: 'legacy detail',
    charCaptions: [{ id: 'adult', prompt: 'adult woman', negativePrompt: '', useCoords: false, x: 0.5, y: 0.5 }],
    workbenchImage: source,
  });
});
afterEach(() => { setWorkspaceRuntime(null); vi.unstubAllGlobals(); });

describe('inpaint settings of the rebuilt canvas (step 4b3; the old independent-recipe editor checks)', () => {
  it('shows the separate recipe: its positive prompt, Style and seed, and the source size; no base-only sections', () => {
    const html = renderToStaticMarkup(<><InpaintSettings /><ParamStrip mode="inpaint" open setOpen={vi.fn()} /></>);
    expect(html).toContain('data-tag="small silver brooch"');
    expect(html).toContain('data-tag="local shading"');
    expect(html).toContain('value="222"');
    expect(text(html)).toContain(en('cv.size.locked', { size: '1216×832' }));
    expect(html).not.toContain('base composition');
    expect(html).not.toContain('data-tag="base style"');
    expect(html).not.toContain('data-testid="cv-characters"');
    expect(html).not.toContain('data-testid="cv-references"');
    expect(html).toContain('aria-checked="true"'); // the separate-settings switch is on
  });
  it('edits the separate negative prompt without the base lock', () => {
    const html = renderToStaticMarkup(<InpaintSettings />);
    expect(html).toContain('oversized badge');
    expect(html).not.toContain('base negative');
    expect(html).not.toContain(`aria-label="${en('cv.unlock')}"`);
    expect(html).not.toContain(`>${en('cv.unlock')}<`);
  });
  it('without the separate recipe: the inpaint positive prompt and the shared base negative prompt with its lock', () => {
    useAppStore.setState({ inpaintRecipe: null });
    expect(renderToStaticMarkup(<InpaintSettings />)).toContain('legacy detail');
    const html = renderToStaticMarkup(<InpaintSettings />);
    expect(html).toContain('base negative');
    expect(html).toContain(`aria-label="${en('cv.unlock')}"`);
  });
  it('names why a click would be refused before any request', () => {
    const block = () => { let value = ''; function Probe() { value = useInpaintBlock(); return null; } renderToStaticMarkup(<Probe />); return value; };
    expect(block()).toBe(en('cv.ip.needMask'));
    useAppStore.setState({ inpaintMask: 'mask' });
    expect(block()).toBe('');
    useAppStore.setState({ vibeImages: [{ id: 'v', base64: 'x', previewUrl: '', infoExtracted: 1, strength: 1 }] });
    expect(block()).toBe(en('cv.ip.noRefs'));
    useAppStore.setState({ vibeImages: [], inpaintRecipe: { ...useAppStore.getState().inpaintRecipe!, model: 'nai-diffusion-5-full' } });
    expect(block()).toBe(en('cv.ip.modelMismatch'));
  });
});

describe('base sections', () => {
  it('render the base recipe with characters, references and locks', () => {
    const html = renderToStaticMarkup(<><ModelSection /><PromptSection /><StyleSection /><CharactersSection /><ReferencesSection /><ParamsSection /></>);
    expect(html).toContain('data-tag="base composition"');
    expect(html).toContain('data-tag="base style"');
    expect(html).toContain('data-tag="adult woman"');
    expect(html).toContain('data-testid="cv-char-radar"');
    expect(html).toContain('data-testid="cv-references"');
    expect(html).toContain('value="111"');
    expect(html).toContain('data-testid="cv-size-832x1216"');
  });
  it('shows the old joining notice (strict replay and ordinary legacy) in the settings', () => {
    const strict = { ...useAppStore.getState().params, preservePromptText: true };
    delete (strict as Partial<typeof strict>).promptAssemblyVersion;
    useAppStore.setState({ params: strict });
    let html = renderToStaticMarkup(<ParamsSection />);
    expect(html).toContain('data-prompt-assembly="strict"');
    expect(text(html)).toContain(en('cv.asm.strictHint'));
    useAppStore.setState({ params: { ...strict, preservePromptText: false } });
    html = renderToStaticMarkup(<ParamsSection />);
    expect(html).toContain('data-prompt-assembly="legacy"');
    useAppStore.setState({ params: { ...strict, preservePromptText: false, promptAssemblyVersion: 1 } });
    // The literal joining (v1) shows its status line, without the switch (the old assemblyV1 status).
    const v1 = renderToStaticMarkup(<ParamsSection />);
    expect(v1).toContain('data-prompt-assembly="v1"');
    expect(text(v1)).toContain(en('cv.asm.v1'));
    expect(v1).not.toContain(en('cv.asm.adopt'));
  });
});

describe('manuscript rail', () => {
  const strip = (mode: 't2i' | 'i2i' | 'inpaint', open = false) => renderToStaticMarkup(<ParamStrip mode={mode} open={open} setOpen={vi.fn()} />);
  const inputs = (html: string) => html.match(/<textarea\b[^>]*>/g) ?? [];

  it('keeps the draft badge on untitled sections and the header controls outside the chapter heading', () => {
    expect(renderToStaticMarkup(<Section badge="Draft" />)).toContain('>Draft<');
    const html = renderToStaticMarkup(<Section title="Title" headerControl={<button>Control</button>} actions={<button>Go</button>} />);
    expect(html).toContain('<h2 class="cv-sh-t">Title</h2><button>Control</button>');
    expect(html).toContain('class="cv-sh-a"><button>Go</button>');
  });

  it('keeps the plate first, defaults to structured block chips, and switches losslessly to raw textareas', () => {
    useAppStore.setState({ activeTab: 'generate', params: {
      ...useAppStore.getState().params,
      positivePrompt: '2girls, {{snowfall}}\nTwo friends wait at the snowy platform.',
      stylePrompt: '1.2::artist:ciloranko::, soft watercolor',
    }, charCaptions: [
      { id: 'a', prompt: 'sailor,  blue shirt', negativePrompt: 'red shirt', useCoords: true, x: .2, y: .3 },
      { id: 'b', prompt: 'fisher, green coat', useCoords: true, x: .8, y: .3 },
    ] });
    for (const generateMode of ['t2i', 'i2i'] as const) {
      useAppStore.setState({ generateMode });
      usePromptView.setState({ mode: 'blocks', gloss: true });
      const blocksHtml = renderToStaticMarkup(<CanvasPage />);
      expect(blocksHtml).toMatch(/data-testid="plate".*cv-resizer.*cv-right.*cv-toolbar.*cv-scroll/s);
      expect(blocksHtml).toContain('data-testid="cv-positive-blocks"');
      expect(blocksHtml).toContain('data-testid="cv-prose-block"');
      expect(blocksHtml).toContain('data-testid="cv-artist-mixer"');
      expect(blocksHtml).toContain('data-artist="ciloranko"');
      expect(blocksHtml).toContain('data-testid="cv-char-radar"');
      expect(blocksHtml).not.toMatch(/cv-ip-source|cv-i2i-source|cv-params"|cv-model-select/);
      expect(blocksHtml).toMatch(/cv-paragraphs.*jump-cv-prompt.*jump-cv-style.*jump-cv-characters.*jump-cv-neg.*jump-cv-references.*cv-scroll/s);
      expect(blocksHtml.includes('cv-i2i-settings')).toBe(generateMode === 'i2i');

      usePromptView.setState({ mode: 'text' });
      const html = renderToStaticMarkup(<CanvasPage />);
      expect(inputs(html).map(input => input.match(/data-testid="([^"]+)"/)?.[1])).toEqual([
        'cv-positive', 'cv-style-input', 'cv-char-prompt-1', 'cv-char-negative-1', 'cv-char-prompt-2', 'cv-negative',
      ]);
      expect(html).toMatch(/01<.*sailor,  blue shirt.*02<.*fisher, green coat.*base negative.*cv-references.*cv-param-strip.*cv-genbar/s);
    }
    usePromptView.setState({ mode: 'text' });
    const enhance = renderToStaticMarkup(<EnhanceSettings />);
    expect(inputs(enhance)).toEqual([expect.stringMatching(/rows="3".*data-testid="cv-positive"/)]);
    expect(enhance).toContain('2girls, {{snowfall}}');
    expect(enhance).not.toContain('base negative');
  });

  it('renders Chinese glosses in zh-CN block mode and exposes single-click cherry-picking when a proof differs', () => {
    useAppStore.setState({
      activeTab: 'generate',
      settings: { ...useAppStore.getState().settings!, language: 'zh-CN', lockStylePrompt: false, lockNegativePrompt: false } as never,
      params: { ...DEFAULT_PARAMS, positivePrompt: '2girls, snowfall', stylePrompt: '1.2::artist:aaa::' },
    });
    useActiveProofCandidate.setState({
      id: 'h2',
      label: '02',
      recipe: {
        params: { positivePrompt: '2girls, {{snowfall}}, shared red scarf', stylePrompt: '0.85::artist:aaa::' },
        seed: 1234,
        characters: null,
      },
    });
    const html = renderToStaticMarkup(<CanvasPage />);
    expect(html).toContain('cv-btag-zh');
    expect(html).toContain('data-testid="cv-proof-cherrypick"');
    expect(html).toContain('shared red scarf');
    expect(html).toContain('0.85×');
  });

  it('folds empty unlocked paragraphs to their headings without hiding a locked or nonempty field', () => {
    usePromptView.setState({ mode: 'text' });
    useAppStore.setState({ settings: { ...useAppStore.getState().settings!, lockStylePrompt: false, lockNegativePrompt: false }, params: { ...DEFAULT_PARAMS, stylePrompt: '', negativePrompt: '' } });
    const empty = renderToStaticMarkup(<CanvasPage />);
    expect(empty.match(/class="cv-fold" type="button" aria-expanded="false"/g)).toHaveLength(2);
    expect(empty).toContain('cv-style-presets');
    expect(empty).toContain('cv-negative-library');
    expect(inputs(empty).map(input => input.match(/data-testid="([^"]+)"/)?.[1])).toEqual(['cv-positive', 'cv-char-prompt-1']);
    useAppStore.setState({ settings: { ...useAppStore.getState().settings!, lockStylePrompt: true }, params: { ...DEFAULT_PARAMS, stylePrompt: '', negativePrompt: 'A long paragraph. '.repeat(140) } });
    const full = renderToStaticMarkup(<CanvasPage />);
    expect(full).toContain('data-testid="cv-negative"');
    expect(full).toContain('data-testid="cv-style-input"');
    expect(full).not.toContain('cv-weights');
  });

  it('keeps a single local/gallery chooser on the plate, not another one on the settings sheet', () => {
    useAppStore.setState({ workbenchImage: null });
    for (const mode of ['inpaint', 'i2i', 'upscale', 'enhance', 'director'] as const) {
      const html = renderToStaticMarkup(<SourceControl mode={mode} empty />);
      expect(html).toContain('cv-source-pick');
      expect(html).toContain('cv-source-library');
      expect(html.match(/type="file"/g)).toHaveLength(1);
    }
    expect(renderToStaticMarkup(<><I2ISettings /><InpaintSettings /><EnhanceSettings /><UpscaleSettings /><DirectorSettings /></>)).not.toMatch(/cv-source-pick|cv-source-replace|cv-pp-source|cv-ip-source/);
  });

  it.each(['inpaint', 'i2i', 'upscale', 'enhance', 'director'] as const)('states why %s is disabled and shows no price when no input exists', mode => {
    useAppStore.setState({ workbenchImage: null, account: { hasToken: true },
      ...(mode === 'director' || mode === 'upscale' ? { activeTab: 'postprocess', postprocessMode: mode }
        : mode === 'inpaint' ? { activeTab: 'inpaint' } : { activeTab: 'generate', generateMode: mode }) });
    const html = renderToStaticMarkup(<CanvasPage />);
    expect(html).toContain(en('cv.gen.noImage'));
    expect(html).toMatch(/data-testid="cv-generate"[^>]+disabled=""[^>]+data-quote-amount=""/);
    expect(html).toMatch(/data-testid="cv-cost"[^>]*><\/small>/);
  });

  it('exposes model, size, sampling, schedule and output only inside the desk', () => {
    const desk = strip('t2i', true);
    for (const id of ['cv-param-desk', 'cv-param-close', 'cv-model-select', 'cv-size-832x1216', 'cv-steps', 'cv-cfg', 'cv-sampler', 'cv-noise', 'cv-seed', 'cv-output']) {
      expect(desk).toContain(`data-testid="${id}"`);
      expect(strip('t2i')).not.toContain(`data-testid="${id}"`);
    }
    expect(text(strip('t2i'))).toMatch(/V4.5 Full · Anime 832×1216 .*steps · CFG .*#111/);
    for (const part of ['model', 'size', 'sampling', 'seed', 'seed-mode']) expect(strip('t2i')).toContain(`data-testid="cv-strip-${part}"`);
  });

  it('shows the execution steps at Medium, preserving the editable negative for High', () => {
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, model: 'nai-diffusion-5-full', negativePrompt: 'saved UC', effort: 'medium', steps: 31 } });
    expect(strip('t2i')).toContain('14 steps');
    expect(renderToStaticMarkup(<ParamsSection />)).toContain('data-testid="cv-effort-fixed"');
    expect(renderToStaticMarkup(<PromptSection negative />)).toContain('data-testid="cv-effort-neg"');
    expect(renderToStaticMarkup(<PromptSection negative />)).toContain('data-tag="saved UC"');
    usePromptView.setState({ mode: 'text' });
    expect(renderToStaticMarkup(<PromptSection negative />)).toContain('>saved UC</textarea>');
    expect(text(strip('t2i'))).toContain('V5 Full · Anime · Medium');
    expect(useAppStore.getState().params.steps).toBe(31);
    expect(strip('inpaint')).toContain('#222');
    expect(strip('inpaint')).toContain('1216×832');
    useAppStore.setState({ inpaintRecipe: null, inpaintModel: 'nai-diffusion-5-full-inpainting' });
    expect(strip('inpaint')).toContain('14 steps');
  });

  it('uses the same original/latest image for the thumbnail, adaptive settings and index; noise seed stays in settings', () => {
    useAppStore.setState({ i2iSourceMode: 'original', i2iSizeMode: 'adaptive', i2iOriginalImage: { ...source, width: 512, height: 768 },
      params: { ...DEFAULT_PARAMS, width: 1024, height: 1024 }, charCaptions: [{ id: 'a', prompt: 'one', useCoords: true, x: 0, y: 1 }] });
    const card = renderToStaticMarkup(<SourceControl mode="i2i" />);
    expect(card).toContain('cv-source-replace');
    expect(card).not.toContain('cv-i2i-strength');
    expect(renderToStaticMarkup(<I2ISettings />)).toContain('cv-i2i-strength');
    expect(text(card)).toContain('512×768');
    expect(text(card)).not.toContain(en('cv.i2i.noiseSeed'));
    expect(text(renderToStaticMarkup(<ParamsSection imageToImage />))).toContain(en('cv.i2i.noiseSeed'));
    expect(strip('i2i')).toContain('512×768');
    const characters = renderToStaticMarkup(<CharactersSection />);
    expect(characters).toContain('data-testid="cv-char-position"');
    expect(characters).not.toContain('cv-pad');
    expect(characters).not.toMatch(/cv-char-xy|type="number"/);
    expect(characters).toContain('0.00, 1.00');
    useAppStore.setState({ i2iSourceMode: 'latest' });
    expect(strip('i2i')).toContain('1216×832');
    useAppStore.setState({ i2iSizeMode: 'custom' });
    expect(strip('i2i')).toContain('1024×1024');
  });
});

describe('post tools', () => {
  it('enhance: output size, the Txt2Img prompt it uses, and the 2× limit', () => {
    let html = renderToStaticMarkup(<EnhanceSettings />);
    expect(text(html)).toContain('base composition');
    expect(text(html)).toContain('1216×832 →');
    useAppStore.setState({ enhanceScale: 2, workbenchImage: { ...source, width: 2048, height: 2048 } });
    html = renderToStaticMarkup(<EnhanceSettings />);
    expect(html).toContain('cv-note--warn');
  });
  it('upscale: the shrink before a large source, and the 4× output limit', () => {
    useAppStore.setState({ upscaleScale: 2, workbenchImage: { ...source, width: 1024, height: 1536 } });
    const html = renderToStaticMarkup(<UpscaleSettings />);
    const prepared = fitSizeWithinPixels(1024, 1536, 1024 * 1024);
    expect(prepared.resized).toBe(true);
    expect(text(html)).toContain(`${prepared.width}×${prepared.height}`);
    useAppStore.setState({ upscaleScale: 4 });
    expect(renderToStaticMarkup(<UpscaleSettings />)).toContain('cv-note--warn');
  });
  it('director: six tools, the colorize prompt and the emotion controls only for their tool', () => {
    let html = renderToStaticMarkup(<DirectorSettings />);
    for (const tool of ['bg-removal', 'lineart', 'sketch', 'colorize', 'emotion', 'declutter']) expect(html).toContain(`data-testid="cv-pp-tool-${tool}"`);
    expect(html).not.toContain('data-testid="cv-pp-colorize"');
    useAppStore.setState({ directorTool: 'colorize' });
    html = renderToStaticMarkup(<DirectorSettings />);
    expect(html).toContain('data-testid="cv-pp-colorize"');
  });
});

describe('cost beside the generate button', () => {
  it('keeps the concrete action name when another batch is already running', () => {
    const queue = vi.spyOn(monitor, 'useQueueView').mockReturnValue({ loaded: true, error: '', batches: [{ batchId: 'running-batch', status: 'running', items: [{ status: 'running' }] } as never] });
    try {
      useAppStore.setState({ account: { hasToken: true }, activeTab: 'generate', generateMode: 't2i' });
      expect(renderToStaticMarkup(<CanvasPage />)).toContain('Generate · Queue');
      useAppStore.setState({ activeTab: 'postprocess', postprocessMode: 'upscale', upscaleScale: 2 });
      expect(renderToStaticMarkup(<CanvasPage />)).toContain('Upscale 2× · Queue');
    } finally { queue.mockRestore(); }
  });

  it('reads free, estimated, official, loading and the reasons', () => {
    const t = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => en(key, params);
    expect(costText(t, { ok: true, amount: 0, source: 'official-api' } as never, false)).toBe(en('cv.gen.free'));
    expect(costText(t, { ok: true, amount: 3, source: 'estimate-formula' } as never, false)).toBe(en('cv.gen.cost', { n: 3 }));
    expect(costText(t, { ok: true, amount: 17, source: 'official-api' } as never, false)).toBe(en('cv.gen.costExact', { n: 17 }));
    expect(costText(t, null, true)).toBe(en('cv.gen.costLoading'));
    expect(costText(t, { ok: true, amount: 7 } as never, true)).toBe(en('cv.gen.costLoading'));
    expect(costText(t, { ok: false, reason: 'missing-image' } as never, false)).toBe(en('cv.gen.noImage'));
  });
});

describe('agent drafts', () => {
  const draft = { draftId: 'draft-1', baseRevision: 4, kind: 'edit' as const, changes: [
    { field: 'params.positivePrompt', before: '1girl, solo, cafe interior, window light, holding cup, upper body, warm lighting', after: '1girl, solo, cafe interior, evening, holding cup, cowboy shot, warm lighting' },
    { field: 'params.width', before: 832, after: 1216 }, { field: 'params.height', before: 1216, after: 832 },
    { field: 'params.seedMode', before: 'fixed', after: 'random' },
  ] };
  const controller = (draftView: Omit<WorkspaceView, 'handoff'>) => {
    const view: WorkspaceView = { ...draftView, handoff: null };
    return { getView: () => view, subscribe: () => () => {}, execute: vi.fn(), discardDraft: vi.fn() } as unknown as WorkspaceController;
  };

  it('maps fields to the manuscript groups', () => {
    expect(draftGroup('params.positivePrompt')).toBe('prompt');
    expect(draftGroup('params.width')).toBe('size');
    expect(draftGroup('params.seed')).toBe('seed');
    expect(draftGroup('params.steps')).toBe('params');
    expect(draftGroup('charCaptions')).toBe('chars');
    expect(draftGroup('inpaintRecipe.stylePrompt')).toBe('inpaintStyle');
    expect(draftGroup('inpaintMask')).toBe('mask');
    expect(draftGroup('augmentOptions')).toBe('director');
  });
  it('merges width and height, and seed and its mode, into one review row each', () => {
    const rows = reviewRows(draft, { seed: 1844674 });
    expect(rows.map(row => row.id)).toEqual(['params.positivePrompt', 'params.size', 'params.seed']);
    const t = (key: Parameters<typeof uiText>[1], params?: Record<string, string | number>) => en(key, params);
    expect(valueText(t, rows[1], rows[1].before, 'en-US')).toBe('832 × 1216');
    expect(valueText(t, rows[1], rows[1].after, 'en-US')).toBe('1216 × 832');
    expect(valueText(t, rows[2], rows[2].before, 'en-US')).toBe('1844674');
    expect(valueText(t, rows[2], rows[2].after, 'en-US')).toBe(en('cv.draft.random'));
  });
  it('marks removed and added prompt parts and shortens long unchanged runs', () => {
    const diff = promptDiff(draft.changes[0].before as string, draft.changes[0].after as string);
    expect(diff.before.filter(part => part.op === 'del').map(part => part.text)).toEqual(['window light', 'upper body']);
    expect(diff.after.filter(part => part.op === 'ins').map(part => part.text)).toEqual(['evening', 'cowboy shot']);
    expect(elide(diff.before).some(part => part.op === 'gap')).toBe(true);
  });
  it('shows a cyan banner with discard, review and apply; an out-of-date draft turns yellow and can only be discarded', () => {
    setWorkspaceRuntime(controller({ workspaceId: 'w', revision: 4, draft, undoAvailable: false }));
    let html = renderToStaticMarkup(<DraftLayer />);
    expect(html).toContain('data-testid="cv-draft-banner"');
    expect(text(html)).toContain(en('cv.draft.title', { name: 'Agent' }));
    for (const id of ['cv-draft-discard', 'cv-draft-review', 'cv-draft-apply']) expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain('data-stale');
    setWorkspaceRuntime(controller({ workspaceId: 'w', revision: 5, draft, undoAvailable: false }));
    html = renderToStaticMarkup(<DraftLayer />);
    expect(html).toContain('data-stale="true"');
    expect(text(html)).toContain(en('cv.draft.stale'));
    expect(html).toContain('data-testid="cv-draft-discard"');
    expect(html).not.toContain('data-testid="cv-draft-apply"');
  });
  it('never shows a source the window staged itself, and marks only the changed sections', () => {
    setWorkspaceRuntime(controller({ workspaceId: 'w', revision: 4, draft: { ...draft, kind: 'source_selection', origin: 'client' }, undoAvailable: false }));
    expect(renderToStaticMarkup(<DraftLayer />)).toBe('');
    setWorkspaceRuntime(controller({ workspaceId: 'w', revision: 4, draft, undoAvailable: false }));
    const html = renderToStaticMarkup(<><PromptSection /><StyleSection /><ParamsSection /></>);
    expect(html.match(/cv-draft-badge/g)?.length).toBe(2); // prompt and settings, not Style
    expect(html).toContain('is-draft'); // the target size chip
    expect(html).toContain('base composition'); // the value itself is unchanged
  });
});

describe('library picker (step 4b3c)', () => {
  it('asks the library page list for one kind, archived left out', async () => {
    const { pickerRequest } = await import('./LibraryPicker');
    expect(pickerRequest('tag', ' cat ')).toEqual({ action: 'ui-list', kinds: ['tag'], query: 'cat', archived: 'exclude', sortBy: 'updatedAt', sortDirection: 'desc' });
    expect(pickerRequest('history', '')).toMatchObject({ kinds: ['history'], sortBy: 'createdAt' });
  });
  it('inserts tags and combos with their weights, snippets and presets as written; Danbooru artists as artist:', async () => {
    const { insertionText, danbooruText } = await import('./LibraryPicker');
    const item = (kind: string, payload: Record<string, unknown>) => ({ kind, id: 'x', revision: 1, name: 'n', payload }) as never;
    expect(insertionText(item('tag', { kind: 'tag', name: 'n', tag: { text: 'smile', source: 'danbooru', category: 'general', target: 'base' } }))).toBe('smile');
    expect(insertionText(item('combo', { kind: 'combo', name: 'n', components: [{ text: 'rain', source: 'english', category: null, target: 'base', weight: 1.2 }, { text: 'wlop', source: 'danbooru', category: 'artist', target: 'style', weight: 1 }] }))).toBe('1.2::rain ::, artist:wlop');
    expect(insertionText(item('prompt_chunk', { content: 'night, city' }))).toBe('night, city');
    expect(insertionText(item('positive_preset', { prompt: '1girl, cafe' }))).toBe('1girl, cafe');
    expect(danbooruText('wlop', 1)).toBe('artist:wlop');
    expect(danbooruText('smile', 0)).toBe('smile');
  });
  it('the prompt box opens the picker from 预设 and 素材库; the old preset and snippet buttons are gone', () => {
    const html = renderToStaticMarkup(<PromptSection />);
    expect(html).toContain('data-testid="cv-prompt-presets"');
    expect(html).toContain('data-testid="cv-prompt-library"');
    expect(html).not.toContain('prompt-tool-btn');
    const refs = renderToStaticMarkup(<ReferencesSection />);
    expect(refs).toContain('data-testid="cv-ref-presets"');
  });
});

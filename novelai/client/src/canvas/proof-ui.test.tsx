import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetQueryClient, assetQueryKey } from '../asset-library/query';
import { SHORTCUT_BLOCKERS } from '../library/model';
import { useAppStore } from '../store';
import { arrangeProofs } from './proof-model';
import { ProofRecipe, RecipeRow } from './ProofRecipe';
import type { ProofBrowser } from './ProofStrip';
import { ProofViewport, proofShortcut } from './ProofViewport';
import type { RecipeSide } from './proof-recipe';

afterEach(() => { assetQueryClient.clear(); vi.unstubAllGlobals(); });

const saved = (api: object, id: string, prompt: string, seed: number, size = 1024) => assetQueryClient.setQueryData(assetQueryKey(api, 'detail', 'history', id, undefined), {
  item: { id, name: id.toUpperCase(), kind: 'history', revision: 1, payload: { model: 'full', width: size, height: size, actualSeed: seed, params: { positivePrompt: prompt, width: size, height: size } } },
  assets: [{ role: 'preview', id: 'thumb', fileUrl: 'tiny.png' }, { role: 'original', id: 'orig', fileUrl: `${id}-full.png` }],
});
const shelf = (rows: Array<[string, number, number]>) => arrangeProofs(null, rows.map(([id, width, height]) => ({ id, width, height, agent: false, createdAt: '' })), false);

describe('read-only proof viewer', () => {
  it('prints both originals and compares A’s recipe with B’s, without a scrolling prompt or touching the canvas', () => {
    const api = { assetLibrary: vi.fn() };
    const read = vi.fn();
    const stop = useAppStore.subscribe(read);
    const before = useAppStore.getState();
    saved(api, 'a', 'evening, lantern', 3, 512);
    saved(api, 'b', 'morning, lantern', 0);
    const browser = { api, active: true, pin: vi.fn(), move: vi.fn(), close: vi.fn(), shelf: shelf([['a', 512, 768], ['b', 1024, 1024]]) } as unknown as ProofBrowser;
    const a = { id: 'a', name: 'A', width: 512, height: 768, fileUrl: 'first.png' };
    const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={{ kind: 'pair', a, bId: 'b', seq: 1 }} />);
    stop();
    expect(html).toMatch(/data-side="A" data-history-id="a"[^>]*><div class="cv-zoom-frame cv-proof-leaf"><img[^>]+src="first.png"/);
    expect(html).toMatch(/data-side="B" data-history-id="b"[^>]*><div class="cv-zoom-frame cv-proof-leaf"><img[^>]+src="b-full.png"/);
    expect(html).not.toContain('tiny.png');
    // Until B decodes, its leaf waits faded under a spinner.
    expect(html).toMatch(/class="cv-zoom-img is-decoding"[^>]+src="b-full.png"/);
    expect(html).toMatch(/data-testid="proof-diff"[^>]*><span>3 differences: Prompt · Seed · Size<\/span>/);
    expect(html).not.toMatch(/cv-proof-prompt|cv-proof-recipe/);
    // B's actions keep their place, disabled, until B's original has decoded: neither an adoption nor a share can start.
    expect(html).not.toMatch(/data-testid="proof-(adopt|handoff)"/);
    expect(html).toMatch(/data-testid="proof-handoff-slot"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="proof-adopt-slot"[^>]*disabled=""[^>]*>Adopt B’s settings</);
    expect(api.assetLibrary).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toBe(before);
  });

  it('reserves B’s leaf at its slot’s shape before the original is read', () => {
    const api = { assetLibrary: vi.fn() };
    const browser = { api, active: true, shelf: shelf([['a', 512, 768], ['b', 832, 1216]]) } as unknown as ProofBrowser;
    const a = { id: 'a', name: 'A', width: 512, height: 768, fileUrl: 'first.png' };
    const html = renderToStaticMarkup(<ProofViewport browser={browser} proof={{ kind: 'pair', a, bId: 'b', seq: 2 }} />);
    expect(html).toContain(`data-page="B" style="--ratio:${832 / 1216}"`);
    expect(html).toContain(`--sum:${512 / 768 + 832 / 1216}`);
    expect(html).toMatch(/data-side="B" data-history-id="b"[^>]*><div class="cv-zoom-frame cv-proof-leaf"><\/div><div class="cv-proof-leaf-wait">/);
    // The foot is laid out in full while B is read: an empty recipe slot and B's actions, disabled.
    expect(html).toMatch(/class="cv-proof-foot"><div class="cv-recipe is-pending" data-testid="proof-recipe" aria-hidden="true"><\/div>/);
    expect(html).toContain('data-testid="proof-handoff-slot"');
    expect(html).toContain('data-testid="proof-adopt-slot"');
  });

  it('opens a recipe difference in place, tag by tag for prompts and as values otherwise', () => {
    const side = (prompt: string, seed: number | null): RecipeSide => ({ params: { positivePrompt: prompt, steps: 28 }, seed, characters: null });
    const recipe = (before: RecipeSide | null, after: RecipeSide | null, extra = {}) =>
      renderToStaticMarkup(<ProofRecipe before={before} after={after} names={['A', 'B']} open={false} onOpen={vi.fn()} {...extra} />);
    const collapsed = recipe(side('snow, red scarf', 1), side('snow, blue scarf', null));
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).toContain('2 differences: Prompt · Seed');
    expect(collapsed).not.toContain('cv-recipe-rows');
    const open = recipe(side('snow, red scarf', 1), side('snow, blue scarf', null), { open: true });
    expect(open).toMatch(/data-open="true".*aria-expanded="true".*cv-recipe-rows.*data-field="positive".*data-field="seed"/);
    // The previous comparison stays, dimmed and inert, while the next B is read.
    expect(recipe(side('a', 1), side('b', 1), { stale: true })).toContain('aria-busy="true"');
    expect(renderToStaticMarkup(<ProofRecipe before={side('x', 1)} after={side('x', 1)} names={['Canvas', 'Preview 03']} open={false} onOpen={vi.fn()} />)).toContain('Canvas and Preview 03 share a recipe');
    for (const [before, after] of [[null, side('x', 1)], [side('x', 1), null]] as const) expect(recipe(before, after)).toContain('class="cv-recipe is-pending"');
    const prompt = renderToStaticMarkup(<RecipeRow names={['A', 'B']} change={{ field: 'positive', id: 'params.positivePrompt', kind: 'text', before: 'snow, red scarf', after: 'snow, blue scarf' }} />);
    expect(prompt).toMatch(/data-op="same">snow<.*data-op="del">red scarf<.*data-op="same">snow<.*data-op="ins">blue scarf</);
    const seed = renderToStaticMarkup(<RecipeRow names={['A', 'B']} change={{ field: 'seed', id: 'params.seed', kind: 'seed', before: { seed: 1, seedMode: 'fixed' }, after: { seedMode: 'random' } }} />);
    expect(seed).toMatch(/>1<.*>Random</);
  });

  it('lets the editor, IME, dialogs, menus and a mask stroke own their keys', () => {
    const querySelector = vi.fn();
    vi.stubGlobal('document', { querySelector });
    class Input { closest(selector: string) { return selector.includes('textarea'); } }
    vi.stubGlobal('Element', Input);
    const key = (key: string, extra = {}) => proofShortcut({ key, ...extra } as KeyboardEvent);
    for (const name of ['Escape', 'ArrowLeft', 'ArrowRight']) {
      expect(key(name)).toBe(name);
      for (const extra of [{ target: new Input() }, { isComposing: true }, { defaultPrevented: true }, { metaKey: true }, { ctrlKey: true }]) expect(key(name, extra)).toBeNull();
      querySelector.mockReturnValueOnce({});
      expect(key(name)).toBeNull();
    }
    for (const selector of [SHORTCUT_BLOCKERS, ':popover-open', '.cv-pop', '.cv-sheet', '[data-mask-drawing="true"]']) {
      expect(querySelector).toHaveBeenCalledWith(expect.stringContaining(selector));
    }
    expect(key('Enter')).toBeNull();
  });

  it('turns proofs with the arrows while the parameter desk is open, unless focus is inside it', () => {
    class Node { constructor(private inside: boolean) {} closest(selector: string) { return this.inside && selector === '.cv-param-desk' ? {} : null; } }
    vi.stubGlobal('Element', Node);
    vi.stubGlobal('document', { querySelector: (selector: string) => selector === '.cv-param-desk' ? {} : null });
    const key = (key: string, inside = false) => proofShortcut({ key, target: new Node(inside) } as unknown as KeyboardEvent);
    expect(key('ArrowLeft')).toBe('ArrowLeft');
    expect(key('ArrowRight')).toBe('ArrowRight');
    expect(key('ArrowRight', true)).toBeNull();
    expect(key('Escape')).toBeNull();
    expect(key('x')).toBeNull();
  });
});

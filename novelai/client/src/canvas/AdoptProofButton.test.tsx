import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useAppStore } from '../store';
import { DEFAULT_PARAMS, type HistoryItem } from '../types';
import { dismissToast, getToasts } from '../ui';
import { createRendererWorkspace } from '../workspace/adapter';
import { setWorkspaceRuntime } from '../workspace/runtime';
import { adoptProof, AdoptProofButton } from './AdoptProofButton';
import { DraftUndoChip, undoLastApplied } from './DraftReview';
import { HistoryParametersDialog } from './HistoryParametersDialog';
import { HandoffStatus } from './ProofViewport';
import type { ProofBrowser } from './ProofStrip';

// Read the live state on the server and render dialog portals inline.
vi.mock('../store', async importOriginal => {
  const actual = await importOriginal<typeof import('../store')>();
  const store = actual.useAppStore;
  return { ...actual, useAppStore: Object.assign((select: (state: ReturnType<typeof store.getState>) => unknown) => select(store.getState()), store) };
});
vi.mock('../ui/Portal', () => ({ UiPortal: ({ children }: { children: unknown }) => children, uiPortalRoot: () => null }));

const image: HistoryItem = {
  id: 'proof', filePath: '/proof.png', fileUrl: 'fixture://proof', width: 832, height: 1216, date: '2026-09-12', createdAt: '2026-09-12',
  feature: 't2i', model: DEFAULT_PARAMS.model, actualSeed: 0, params: { ...DEFAULT_PARAMS, positivePrompt: 'summer' },
  characterSnapshot: { version: 1, captions: [] },
};
const setSetting = vi.fn(async () => {});
let controller: ReturnType<typeof createRendererWorkspace>;
beforeEach(() => {
  vi.stubGlobal('window', { naiDesktop: { setSetting }, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout });
  vi.stubGlobal('document', { querySelector: () => null });
  setSetting.mockClear();
  useAppStore.setState({ ...useAppStore.getInitialState(), settings: { language: 'zh-CN', lockStylePrompt: true, lockNegativePrompt: true } as never }, true);
  controller = createRendererWorkspace();
  setWorkspaceRuntime(controller);
});
afterEach(() => {
  setWorkspaceRuntime(null); controller.dispose();
  for (const toast of getToasts()) dismissToast(toast.id);
  vi.unstubAllGlobals();
});

describe('proof adoption controls', () => {
  it('adopts in one click on equal locked prompts, replacing only the adopted B action with one persistent undo', () => {
    const button = renderToStaticMarkup(<AdoptProofButton item={image} />);
    const preview = renderToStaticMarkup(<AdoptProofButton item={image} preview />);
    expect(preview).toContain('采用此稿参数');
    expect(preview).not.toContain('采用 B');
    for (const token of ['proof-adopt', 'ui-btn--sm', 'ui-btn--agent', '采用 B 的参数']) expect(button).toContain(token);
    expect(setSetting).not.toHaveBeenCalled();
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'last edit' }, isGenerating: true, activeTab: 'inpaint' });
    expect(adoptProof(controller, image)).toBeNull();
    expect(useAppStore.getState()).toMatchObject({ params: { positivePrompt: 'summer', seedMode: 'fixed', seed: 0 }, activeTab: 'inpaint' });
    expect(setSetting).toHaveBeenCalledExactlyOnceWith('lastGenerationState', expect.anything());
    expect(getToasts()).toHaveLength(0);
    const actions = (id: string) => renderToStaticMarkup(<DraftUndoChip candidateId={id}><AdoptProofButton item={{ ...image, id }} /></DraftUndoChip>);
    expect(actions(image.id)).toContain('已采用 B 的参数');
    expect(renderToStaticMarkup(<DraftUndoChip candidateId={image.id} preview />)).toContain('已采用此稿参数');
    expect(actions(image.id)).not.toContain('proof-adopt');
    const next = actions('next');
    expect(next).toContain('撤销采用');
    expect(next).toContain('proof-adopt');
    expect(next).not.toContain('已采用 B 的参数');
    undoLastApplied(controller, controller.getView().lastApplied!);
    expect(useAppStore.getState().params.positivePrompt).toBe('last edit');
    expect(renderToStaticMarkup(<DraftUndoChip />)).toBe('');
  });

  it('guards the exact original action when a second adoption or an edit follows', () => {
    adoptProof(controller, image);
    const first = controller.getView().lastApplied!;
    adoptProof(controller, { ...image, params: { ...image.params, positivePrompt: 'winter' } });
    const second = controller.getView().lastApplied!;
    undoLastApplied(controller, first);
    expect(useAppStore.getState().params.positivePrompt).toBe('winter');
    undoLastApplied(controller, second);
    expect(useAppStore.getState().params.positivePrompt).toBe('summer');
    adoptProof(controller, image);
    const third = controller.getView().lastApplied!;
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'manual change' } });
    undoLastApplied(controller, third);
    expect(useAppStore.getState().params.positivePrompt).toBe('manual change');
    expect(renderToStaticMarkup(<DraftUndoChip />)).toBe('');
  });

  it('labels the shared original by its folio instead of misidentifying the next B', () => {
    controller.setHandoff({ historyId: 'b', historyRevision: 3, assetId: 'original' });
    const mark = (bId: string) => renderToStaticMarkup(<HandoffStatus browser={{
      state: { kind: 'pair', a: { id: 'a' }, bId }, shelf: { order: ['a', 'b', 'c'], rows: new Map() },
    } as unknown as ProofBrowser} />);
    expect(mark('b')).toContain('已指给 Agent：B');
    expect(mark('c')).toContain('已指给 Agent：02');
    expect(mark('c')).not.toContain('已指给 Agent：B');
  });

  it('names only differing locks and disables adoption, while the existing history entry is unchanged', () => {
    const locked = { ...image, params: { ...image.params, negativePrompt: 'rain' } };
    const review = adoptProof(controller, locked)!;
    const html = renderToStaticMarkup(<HistoryParametersDialog {...review} onClose={() => {}} />);
    expect(html).toContain('已锁定的字段与试稿不同：负面提示词。');
    expect(html).toMatch(/<button(?=[^>]*data-testid="hp-apply")[^>]*disabled/);
    expect(() => review.adoption(review.initialPlan)).toThrow(expect.objectContaining({ code: 'input_locked' }));
    const old = renderToStaticMarkup(<HistoryParametersDialog item={locked} onClose={() => {}} />);
    expect(old).toContain('应用到画布');
    expect(old).not.toContain('已锁定的字段与试稿不同');
    expect(setSetting).not.toHaveBeenCalled();
  });

  it('routes incomplete, invalid, non-text and blocked recipes to review; stale confirmation never overwrites a newer edit', () => {
    const { characterSnapshot: _unknown, ...legacy } = image;
    for (const item of [legacy, { ...image, feature: 'i2i' }, { ...image, feature: 'upscale' },
      { ...image, params: { positivePrompt: 'only prompt' } }, { ...image, params: { ...image.params, steps: 'invalid' } }]) {
      expect(adoptProof(controller, item as HistoryItem)?.item).toBe(item);
    }
    expect(setSetting).not.toHaveBeenCalled();
    const stale = adoptProof(controller, legacy)!;
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'new edit' } });
    expect(() => stale.adoption(stale.initialPlan)).toThrow(expect.objectContaining({ code: 'conflict' }));
    const ready = adoptProof(controller, legacy)!;
    ready.adoption(ready.initialPlan);
    expect(useAppStore.getState().params.positivePrompt).toBe('summer');
    undoLastApplied(controller, controller.getView().lastApplied!);
    expect(useAppStore.getState().params.positivePrompt).toBe('new edit');
  });
});

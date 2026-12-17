import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useAppStore } from '../store';
import { DEFAULT_PARAMS, type HistoryItem } from '../types';
import { dismissToast, getToasts } from '../ui';
import { createRendererWorkspace } from '../workspace/adapter';
import { setWorkspaceRuntime } from '../workspace/runtime';
import { adoptProof, AdoptProofButton } from './AdoptProofButton';
import { DraftUndoChip } from './DraftReview';
import { HistoryParametersDialog } from './HistoryParametersDialog';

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
  vi.useFakeTimers();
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
  vi.useRealTimers(); vi.unstubAllGlobals();
});

describe('proof adoption controls', () => {
  it('adopts in one click on equal locked prompts, starting from the latest draft, and keeps the undo chip beyond eight seconds', () => {
    const button = renderToStaticMarkup(<AdoptProofButton item={image} />);
    for (const token of ['proof-adopt', 'ui-btn--sm', 'ui-btn--primary', '采用配方']) expect(button).toContain(token);
    expect(setSetting).not.toHaveBeenCalled();
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'last edit' }, isGenerating: true, activeTab: 'inpaint' });
    expect(adoptProof(controller, image)).toBeNull();
    expect(useAppStore.getState()).toMatchObject({ params: { positivePrompt: 'summer', seedMode: 'fixed', seed: 0 }, activeTab: 'inpaint' });
    expect(setSetting).toHaveBeenCalledExactlyOnceWith('lastGenerationState', expect.anything());
    expect(getToasts()[0]).toMatchObject({ durationMs: 8000, action: { onClick: expect.any(Function) } });
    vi.advanceTimersByTime(7999); expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1); expect(getToasts()).toHaveLength(0);
    expect(renderToStaticMarkup(<DraftUndoChip />)).toContain('撤销采用');
    const action = controller.getView().lastApplied!;
    controller.undoAction(action.actionId, action.revision);
    expect(useAppStore.getState().params.positivePrompt).toBe('last edit');
    expect(renderToStaticMarkup(<DraftUndoChip />)).toBe('');
  });

  it('guards the exact original toast when a second adoption or an edit follows', () => {
    adoptProof(controller, image);
    const first = getToasts()[0].action!;
    adoptProof(controller, { ...image, params: { ...image.params, positivePrompt: 'winter' } });
    const second = getToasts()[0].action!;
    first.onClick();
    expect(useAppStore.getState().params.positivePrompt).toBe('winter');
    second.onClick();
    expect(useAppStore.getState().params.positivePrompt).toBe('summer');
    adoptProof(controller, image);
    const third = getToasts().find(toast => toast.action)!.action!;
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'manual change' } });
    third.onClick();
    expect(useAppStore.getState().params.positivePrompt).toBe('manual change');
    expect(renderToStaticMarkup(<DraftUndoChip />)).toBe('');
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
    getToasts()[0].action!.onClick();
    expect(useAppStore.getState().params.positivePrompt).toBe('new edit');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planHistoryParameters } from '../history-parameters';
import { useAppStore } from '../store';
import { DEFAULT_PARAMS, type HistoryItem } from '../types';
import { createWorkspaceController, type WorkspacePort } from './controller';
import { pickCreativeState } from './state';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=';
const first = { prompt: 'gardener', useCoords: false, x: .5, y: .5 };
const { promptAssemblyVersion: _marker, ...legacyParams } = DEFAULT_PARAMS;
const picture: HistoryItem = {
  id: 'proof', filePath: '/proof.png', fileUrl: 'fixture://proof', width: 832, height: 1216, date: '2026-09-12', createdAt: '2026-09-12',
  feature: 't2i', model: DEFAULT_PARAMS.model, actualSeed: 0, params: { ...legacyParams, positivePrompt: 'sunlight', seed: 27, seedMode: 'random' },
  characterSnapshot: { version: 1, captions: [first, { ...first, prompt: 'florist' }] },
};
const apply = vi.fn<WorkspacePort['apply']>((patch) => useAppStore.setState(patch));
const activity = vi.fn<WorkspacePort['readActivity']>();
let controller: ReturnType<typeof createWorkspaceController>;
const identity = () => ({ workspaceId: 'test', expectedRevision: controller.getView().revision });
function prepare(item = picture) {
  const { params, charCaptions } = useAppStore.getState();
  return { ...identity(), historyId: item.id, plan: planHistoryParameters(item, params, charCaptions) };
}

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(),
    params: { ...DEFAULT_PARAMS, positivePrompt: 'early morning', promptAssemblyVersion: 1, effort: 'medium', preservePromptText: true,
      metadataReplay: { model: DEFAULT_PARAMS.model, parameters: { straight_alpha: true } } },
    charCaptions: [{ ...first, id: 'keep' }, { ...first, prompt: 'artist', id: 'change' }],
    activeTab: 'inpaint', currentImage: picture, comparisonBeforeImage: picture, workbenchImage: picture, inpaintMask: PNG,
    inpaintRecipe: { ...DEFAULT_PARAMS, positivePrompt: 'independent' },
    vibeImages: [{ id: 'vibe', base64: PNG, previewUrl: 'fixture://vibe', strength: .8, infoExtracted: 1 }],
  }, true);
  apply.mockClear(); activity.mockReturnValue({});
  controller = createWorkspaceController({
    read: () => pickCreativeState(useAppStore.getState()), subscribe: listener => useAppStore.subscribe(listener),
    apply, readActivity: activity, validateImages: async () => {},
  }, 'test');
});
afterEach(() => controller.dispose());

describe('local history adoption', () => {
  it('commits the normalized base recipe and only changed captions in one observable step; undo restores their exact values', () => {
    const before = useAppStore.getState();
    const publish = vi.fn(); controller.subscribe(publish);
    const action = controller.adoptHistory(prepare());
    expect(action).toEqual({ kind: 'history_adoption', actionId: expect.stringMatching(/^adopt-/), historyId: picture.id, revision: 1, previewRevision: 0 });
    expect(controller.getView()).toMatchObject({ lastApplied: action, undoAvailable: true, handoff: null });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    const after = useAppStore.getState();
    expect(apply).toHaveBeenCalledWith({ params: after.params, charCaptions: after.charCaptions }, false);
    expect(after.params).toMatchObject({ positivePrompt: 'sunlight', seed: 0, seedMode: 'fixed' });
    for (const key of ['metadataReplay', 'preservePromptText', 'promptAssemblyVersion', 'effort']) expect(after.params).not.toHaveProperty(key);
    expect(after.charCaptions[0]).toBe(before.charCaptions[0]);
    expect(after.charCaptions[1].id).not.toBe('change');
    for (const key of ['inpaintMask', 'inpaintRecipe', 'activeTab', 'currentImage', 'comparisonBeforeImage', 'workbenchImage', 'vibeImages'] as const) expect(after[key]).toBe(before[key]);
    useAppStore.setState({ currentImage: null, activeTab: 'generate' });
    controller.undoAction(action.actionId, action.revision);
    expect(apply).toHaveBeenLastCalledWith({ params: before.params, charCaptions: before.charCaptions }, false);
    expect(useAppStore.getState()).toMatchObject({ params: before.params, charCaptions: before.charCaptions, currentImage: null, activeTab: 'generate' });
    expect(controller.getView().undoAvailable).toBe(false);
    expect(() => controller.undoAction(action.actionId, 2)).toThrow(expect.objectContaining({ code: 'undo_unavailable' }));
  });

  it('keeps an unknown legacy group, clears an explicit empty one, never regenerates identical UI ids', () => {
    const original = useAppStore.getState().charCaptions;
    const { characterSnapshot: _snapshot, ...legacy } = picture;
    controller.adoptHistory(prepare(legacy));
    expect(useAppStore.getState().charCaptions).toBe(original);
    controller.adoptHistory(prepare({ ...picture, characterSnapshot: { version: 1, captions: [] } }));
    expect(useAppStore.getState().charCaptions).toEqual([]);
    controller.adoptHistory(prepare());
    const group = useAppStore.getState().charCaptions;
    controller.adoptHistory(prepare());
    expect(useAppStore.getState().charCaptions).toBe(group);
  });

  it('requires both the action and the revision even when the same proof is adopted twice', async () => {
    const a = controller.adoptHistory(prepare());
    const b = controller.adoptHistory(prepare());
    expect(b.revision).toBe(a.revision);
    expect(b.actionId).not.toBe(a.actionId);
    expect(() => controller.undoAction(a.actionId, a.revision)).toThrow(expect.objectContaining({ code: 'undo_unavailable' }));
    await expect(controller.execute('undo_edit', identity())).rejects.toMatchObject({ code: 'undo_unavailable' });
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'manual edit' } });
    expect(controller.getView().undoAvailable).toBe(false);
    for (const revision of [b.revision, controller.getView().revision]) expect(() => controller.undoAction(b.actionId, revision)).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('rejects stale callbacks after the workspace stops tracking store revisions', () => {
    const applied = controller.adoptHistory(prepare());
    const pending = prepare();
    controller.dispose();
    useAppStore.setState({ params: { ...DEFAULT_PARAMS, positivePrompt: 'new workspace' } });
    expect(() => controller.undoAction(applied.actionId, applied.revision)).toThrow(expect.objectContaining({ code: 'workspace_mismatch' }));
    expect(() => controller.adoptHistory(pending)).toThrow(expect.objectContaining({ code: 'workspace_mismatch' }));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not clear a subsequent pending draft or undo its replacement', async () => {
    const previous = controller.adoptHistory(prepare());
    const draft = await controller.execute('draft_edit', { ...identity(), patch: { params: { positivePrompt: 'draft' } } }) as { draftId: string };
    expect(controller.getView().undoAvailable).toBe(false);
    expect(() => controller.undoAction(previous.actionId, previous.revision)).toThrow(expect.objectContaining({ code: 'undo_unavailable' }));
    expect(() => controller.adoptHistory(prepare())).toThrow(expect.objectContaining({ code: 'unapplied_draft' }));
    expect(controller.getView().draft?.draftId).toBe(draft.draftId);
    await controller.execute('apply_edit', { ...identity(), draftId: draft.draftId });
    expect(() => controller.undoAction(previous.actionId, controller.getView().revision)).toThrow(expect.objectContaining({ code: 'undo_unavailable' }));
    controller.undoAction(draft.draftId, controller.getView().revision);
    expect(useAppStore.getState().params.positivePrompt).toBe('sunlight');
  });

  it('refuses an edited plan, stale workspace, newly locked input or unfinished stroke without mutation', () => {
    const request = prepare();
    expect(() => controller.adoptHistory({ ...request, workspaceId: 'other' })).toThrow(expect.objectContaining({ code: 'workspace_mismatch' }));
    const changed = prepare(); changed.plan.patch.steps = 39;
    expect(() => controller.adoptHistory(changed)).toThrow(expect.objectContaining({ uiKey: 'hp.changedPlan' }));
    activity.mockReturnValue({ lockedInputs: { stylePrompt: true } });
    const locked = prepare({ ...picture, params: { ...picture.params, stylePrompt: 'ink' } });
    expect(() => controller.adoptHistory(locked)).toThrow(expect.objectContaining({ code: 'input_locked' }));
    activity.mockReturnValue({ maskEditing: true });
    expect(() => controller.adoptHistory(request)).toThrow(expect.objectContaining({ code: 'workspace_busy' }));
    useAppStore.setState({ batchCount: 7 });
    expect(() => controller.adoptHistory(request)).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('explicit workspace handoff', () => {
  it('projects the selected original only at the top level; changing and clearing preserve attachments, revision and undo', async () => {
    const action = controller.adoptHistory(prepare());
    const before = controller.read();
    expect(before.handoff).toBeNull();
    const original = { historyId: 'proof', historyRevision: 7, assetId: 'asset-1', filePath: '/ignored' };
    controller.setHandoff(original);
    original.assetId = 'external mutation';
    const handoff = { historyId: 'proof', historyRevision: 7, assetId: 'asset-1' };
    expect(controller.getView().handoff).toEqual(handoff);
    expect(await controller.execute('read_workspace', { workspaceId: 'test' })).toEqual({ ...before, handoff });
    controller.setHandoff({ ...handoff, historyId: 'other', assetId: 'asset-2' });
    expect(controller.read().handoff?.historyId).toBe('other');
    controller.setHandoff(null);
    expect(controller.read()).toEqual(before);
    expect(apply).toHaveBeenCalledTimes(1);
    controller.undoAction(action.actionId, action.revision);
    for (const method of ['adoptHistory', 'undoAction', 'setHandoff']) await expect(controller.execute(method, identity())).rejects.toMatchObject({ code: 'method_not_found' });
  });
});
